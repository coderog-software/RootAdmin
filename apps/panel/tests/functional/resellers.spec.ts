import { test } from '@japa/runner'
import { DateTime } from 'luxon'
import testUtils from '@adonisjs/core/services/test_utils'
import router from '@adonisjs/core/services/router'
import env from '#start/env'
import User from '#models/user'
import Server from '#models/server'
import Project from '#models/project'
import Customer from '#models/customer'
import Package from '#models/package'
import Reseller from '#models/reseller'
import DomainClaim from '#models/domain_claim'
import engine from '#services/operation_engine'
import { actorFromUser, type Actor } from '#services/actor'
import { resolver } from '#services/domain_claims'
import { settings } from '#services/settings'
import { RESELLER_ROUTES } from '#middleware/customer_gate_middleware'
import '#app/operations/index'

const PASSWORD = 'a-long-passphrase'
const base = () => `http://${env.get('HOST')}:${env.get('PORT')}`
const inertia = {
  'X-Inertia': 'true',
  'X-Inertia-Version': '1',
  'Accept': 'text/html, application/json',
}
// A 1x1 PNG.
const PNG =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='

/** A browser: keeps cookies, never follows redirects. */
function browser() {
  const jar = new Map<string, string>()
  return async (path: string, init: RequestInit = {}) => {
    const res = await fetch(`${base()}${path}`, {
      ...init,
      redirect: 'manual',
      headers: {
        Accept: 'text/html',
        ...(init.headers as Record<string, string>),
        Cookie: [...jar].map(([k, v]) => `${k}=${v}`).join('; '),
        ...(jar.has('XSRF-TOKEN')
          ? { 'X-XSRF-TOKEN': decodeURIComponent(jar.get('XSRF-TOKEN')!) }
          : {}),
      },
    })
    for (const c of res.headers.getSetCookie()) {
      const [pair] = c.split(';')
      const i = pair.indexOf('=')
      jar.set(pair.slice(0, i), pair.slice(i + 1))
    }
    return res
  }
}

async function signIn(email: string) {
  const go = browser()
  await go('/login')
  const res = await go('/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password: PASSWORD }),
  })
  if (res.status !== 302) throw new Error(`login ${res.status}`)
  return go
}

async function props(pending: Promise<Response>) {
  const res = await pending
  const body = (await res.json()) as { props: Record<string, any> }
  return body.props
}

/** Request an operation and run it; returns the operation (or throws the refusal). */
async function run(name: string, input: Record<string, unknown>, actor: Actor) {
  const { operation } = await engine.request(name, input, actor)
  await engine.drain()
  await operation.refresh()
  return {
    status: operation.status,
    error: operation.error,
    result: (operation.result ? JSON.parse(operation.result) : null) as any,
  }
}

async function world() {
  const server = new Server()
  server.merge({
    name: 'web-1',
    enrolledAt: DateTime.now(),
    lastSeenAt: DateTime.now(),
    facts: '{}',
  })
  await server.save()
  const other = new Server()
  other.merge({
    name: 'web-2',
    enrolledAt: DateTime.now(),
    lastSeenAt: DateTime.now(),
    facts: '{}',
  })
  await other.save()
  const admin = await User.create({
    email: 'boss@resellers.example',
    password: PASSWORD,
    role: 'owner',
  })
  const pool = await Package.create({
    name: 'Pool',
    maxProjects: 2,
    copyMemoryMb: 256,
    copyCpus: 1,
  })
  const north = await Reseller.create({ name: 'Northwind', packageId: pool.id, status: 'active' })
  const south = await Reseller.create({ name: 'Southwind', status: 'active' })
  const pkg = (name: string, resellerId: string | null) =>
    Package.create({ name, copyMemoryMb: 256, copyCpus: 1, resellerId })
  const northPkg = await pkg('Basic', north.id)
  const southPkg = await pkg('Basic', south.id)
  const providerPkg = await pkg('Starter', null)
  const customer = (name: string, packageId: string, resellerId: string | null) =>
    Customer.create({ name, packageId, resellerId, status: 'active' })
  const acme = await customer('Acme', northPkg.id, north.id)
  const zeta = await customer('Zeta', southPkg.id, south.id)
  const own = await customer('Own', providerPkg.id, null)
  const project = (name: string, customerId: string) =>
    Project.create({
      name,
      slug: name.toLowerCase(),
      repoUrl: `https://github.com/x/${name.toLowerCase()}.git`,
      branch: 'main',
      serverId: server.id,
      replicas: 1,
      memoryMb: 256,
      cpus: 1,
      webhookSecret: 'x'.repeat(32),
      customerId,
    })
  const acmeSite = await project('AcmeSite', acme.id)
  const zetaSite = await project('ZetaSite', zeta.id)
  const ownSite = await project('OwnSite', own.id)
  const person = await User.create({
    email: 'ann@northwind.example',
    password: PASSWORD,
    role: 'reseller',
    resellerId: north.id,
  })
  const acmePerson = await User.create({
    email: 'jo@acme.example',
    password: PASSWORD,
    role: 'customer',
    customerId: acme.id,
  })
  const ownPerson = await User.create({
    email: 'li@own.example',
    password: PASSWORD,
    role: 'customer',
    customerId: own.id,
  })
  await engine.request(
    'reseller.servers.set',
    { resellerId: north.id, serverIds: [server.id] },
    actorFromUser(admin, 'ui')
  )
  await engine.drain()
  return {
    server,
    other,
    admin,
    pool,
    north,
    south,
    northPkg,
    southPkg,
    providerPkg,
    acme,
    zeta,
    own,
    acmeSite,
    zetaSite,
    ownSite,
    person,
    acmePerson,
    ownPerson,
    me: actorFromUser(person, 'ui'),
  }
}

test.group('Resellers (M17 part 3)', (group) => {
  group.each.setup(() => testUtils.db().withGlobalTransaction())
  const realTxt = resolver.txt
  const realLookup = resolver.lookup
  group.each.teardown(() => {
    resolver.txt = realTxt
    resolver.lookup = realLookup
    settings.clearCache()
  })

  test('every staff page and action is closed to a reseller account', async ({ assert }) => {
    const w = await world()
    const go = await signIn(w.person.email)
    // The two /oauth pieces here are for apps, not people: they never read the session.
    const skip =
      /^\/(\.well-known|oauth\/token|api|agent|hooks|mcp|login|setup|invite|brand)\b|^\/$/
    let checked = 0
    for (const route of Object.values(router.toJSON()).flat()) {
      if (skip.test(route.pattern) || RESELLER_ROUTES.has(route.name ?? '')) continue
      const matchers: Record<string, { match?: RegExp }> = route.matchers ?? {}
      const path = route.pattern.replace(/:([a-zA-Z]+)/g, (_m: string, name: string) => {
        if (name === 'kind') return 'deployment'
        const match = matchers[name]?.match
        if (match instanceof RegExp && !match.test(w.acme.id)) return '1'
        return name === 'id' ? w.acme.id : '1'
      })
      for (const method of route.methods.filter((m) => m !== 'HEAD')) {
        const res = await go(path, {
          method,
          headers: { 'Content-Type': 'application/json' },
          body: method === 'GET' ? undefined : '{}',
        })
        if (method === 'GET') {
          assert.equal(res.status, 302, `${method} ${route.pattern}`)
          assert.equal(res.headers.get('location'), '/reseller', `${method} ${route.pattern}`)
        } else {
          assert.equal(res.status, 403, `${method} ${route.pattern}`)
        }
        checked++
      }
    }
    assert.isAbove(checked, 50)

    for (const path of ['/reseller', '/reseller/account', `/reseller/customers/${w.acme.id}`]) {
      const res = await go(path, { headers: inertia })
      assert.equal(res.status, 200, path)
    }
    // Staff and customers are sent away from the reseller area.
    const staff = await signIn(w.admin.email)
    const away = await staff('/reseller')
    assert.equal(away.headers.get('location'), '/overview')
    const customer = await signIn(w.acmePerson.email)
    const back = await customer('/reseller')
    assert.equal(back.headers.get('location'), '/portal')
  })

  test("the reseller area shows only the reseller's own customers and projects", async ({
    assert,
  }) => {
    const w = await world()
    const go = await signIn(w.person.email)
    const home = await props(go('/reseller', { headers: inertia }))
    assert.deepEqual(
      home.customers.map((c: any) => c.name),
      ['Acme']
    )
    assert.deepEqual(
      home.packages.map((p: any) => p.packageId),
      [w.northPkg.id]
    )
    assert.equal(home.pool.name, 'Pool')

    const page = await props(go(`/reseller/customers/${w.acme.id}`, { headers: inertia }))
    assert.deepEqual(
      page.servers.map((s: any) => s.name),
      ['web-1']
    )
    const project = await go(`/reseller/projects/${w.acmeSite.id}`, { headers: inertia })
    assert.equal(project.status, 200)
    for (const path of [
      `/reseller/customers/${w.zeta.id}`,
      `/reseller/customers/${w.own.id}`,
      `/reseller/projects/${w.zetaSite.id}`,
      `/reseller/projects/${w.ownSite.id}`,
    ]) {
      const res = await go(path, { headers: inertia })
      assert.equal(res.status, 404, path)
    }
    // People of other resellers and the provider's customers cannot be turned off.
    const toggle = await go(`/reseller/people/${w.ownPerson.id}/toggle`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    })
    assert.equal(toggle.status, 404)
    const mine = await go(`/reseller/people/${w.acmePerson.id}/toggle`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    })
    assert.equal(mine.status, 302)
    await w.acmePerson.refresh()
    assert.isNotNull(w.acmePerson.disabledAt)
  })

  test('operations: own customers and packages only, always filed under the reseller', async ({
    assert,
  }) => {
    const w = await world()
    const refused = (name: string, input: Record<string, unknown>, why: RegExp) =>
      assert.rejects(() => engine.request(name, input, w.me), why)

    await refused('server.ping', { serverId: w.server.id }, /Not available/)
    await refused('secret.set', { name: 'X', value: 'y' }, /Not available/)
    await refused('reseller.set', { resellerId: w.north.id, name: 'Mine' }, /Not available/)
    await refused(
      'reseller.servers.set',
      { resellerId: w.north.id, serverIds: [] },
      /Not available/
    )
    await refused('customer.set', { name: 'X', packageId: w.southPkg.id }, /Not found/)
    await refused('customer.set', { name: 'X', packageId: w.providerPkg.id }, /Not found/)
    await refused(
      'customer.set',
      { customerId: w.zeta.id, name: 'Mine now', packageId: w.northPkg.id },
      /Not found/
    )
    await refused(
      'customer.set',
      { name: 'X', packageId: w.northPkg.id, resellerId: w.south.id },
      /Not found/
    )
    await refused('customer.suspend', { customerId: w.own.id, reason: 'x' }, /Not found/)
    await refused('package.remove', { packageId: w.southPkg.id }, /Not found/)
    await refused('project.scale', { projectId: w.zetaSite.id, replicas: 2 }, /Not found/)
    await refused('project.customer.set', { projectId: w.acmeSite.id, customerId: null }, /Not/)

    const clash = await run('package.set', { name: 'Basic' }, w.me)
    assert.include(clash.error!, 'already exists')
    const pkg = await run('package.set', { name: 'Plus' }, w.me)
    assert.equal(pkg.status, 'succeeded', pkg.error ?? '')
    const created = await Package.findOrFail(pkg.result.packageId)
    assert.equal(created.resellerId, w.north.id)
    const made = await run('customer.set', { name: 'Beta', packageId: created.id }, w.me)
    assert.equal(made.status, 'succeeded', made.error ?? '')
    const beta = await Customer.findOrFail(made.result.customerId)
    assert.equal(beta.resellerId, w.north.id)
    // Billing references are per owner: the same one as another reseller's is fine.
    await Customer.query().where('id', w.zeta.id).update({ external_ref: 'svc-1' })
    const ref = await run(
      'customer.set',
      { customerId: beta.id, name: 'Beta', packageId: created.id, externalRef: 'svc-1' },
      w.me
    )
    assert.equal(ref.status, 'succeeded', ref.error ?? '')
    // And the customer's own project operations work through the reseller.
    const scaled = await run('project.scale', { projectId: w.acmeSite.id, replicas: 2 }, w.me)
    assert.equal(scaled.status, 'succeeded', scaled.error ?? '')
  })

  test('projects: own customers, assigned servers, public repos, pool limits', async ({
    assert,
  }) => {
    const w = await world()
    resolver.lookup = async () => [{ address: '140.82.112.3', family: 4 }]
    const input = (extra: Record<string, unknown> = {}) => ({
      name: 'New site',
      repoUrl: 'https://github.com/acme/new.git',
      branch: 'main',
      serverId: w.server.id,
      customerId: w.acme.id,
      ...extra,
    })
    const refused = (i: Record<string, unknown>, why: RegExp) =>
      assert.rejects(() => engine.request('project.create', i, w.me), why)

    await refused(input({ customerId: undefined }), /must set customerId/)
    await refused(input({ customerId: w.zeta.id }), /Not found/)
    await refused(input({ customerId: w.own.id }), /Not found/)
    await refused(input({ serverId: w.other.id }), /Not found/)
    resolver.lookup = async () => [{ address: '10.0.0.5', family: 4 }]
    await refused(input({ repoUrl: 'https://git.internal.example/x.git' }), /public host/)
    resolver.lookup = async () => [{ address: '140.82.112.3', family: 4 }]

    // The pool allows 2 projects across all the reseller's customers; Acme has 1.
    const ok = await run('project.create', input(), w.me)
    assert.equal(ok.status, 'succeeded', ok.error ?? '')
    const created = await Project.findOrFail(ok.result.projectId)
    assert.equal(created.customerId, w.acme.id)
    const over = await run('project.create', input({ name: 'Third' }), w.me)
    assert.equal(over.status, 'failed')
    assert.include(over.error!, 'pool')

    const removed = await run('project.delete', { projectId: created.id }, w.me)
    assert.equal(removed.status, 'succeeded', removed.error ?? '')
    await assert.rejects(
      () => engine.request('project.delete', { projectId: w.ownSite.id }, w.me),
      /Not found/
    )
  })

  test('domains: only under names the reseller proved with a TXT record', async ({ assert }) => {
    const w = await world()
    const set = (domain: string) =>
      engine.request(
        'project.configure',
        { projectId: w.acmeSite.id, productionDomain: domain },
        w.me
      )
    await assert.rejects(() => set('www.acme.example'), /Verify that you control/)

    const claimed = await run('domain.claim', { hostname: 'acme.example' }, w.me)
    assert.equal(claimed.status, 'succeeded', claimed.error ?? '')
    const claim = await DomainClaim.findOrFail(claimed.result.claimId)
    assert.equal(claim.resellerId, w.north.id)
    assert.equal(claimed.result.record.name, '_rootadmin-challenge.acme.example')

    resolver.txt = async () => [['something-else']]
    const early = await run('domain.claim.verify', { claimId: claim.id }, w.me)
    assert.equal(early.status, 'failed')
    await assert.rejects(() => set('www.acme.example'), /Verify that you control/)

    resolver.txt = async (name) =>
      name === '_rootadmin-challenge.acme.example' ? [[claimed.result.record.value]] : []
    const verified = await run('domain.claim.verify', { claimId: claim.id }, w.me)
    assert.equal(verified.status, 'succeeded', verified.error ?? '')

    const ok = await run(
      'project.configure',
      { projectId: w.acmeSite.id, productionDomain: 'www.acme.example' },
      w.me
    )
    assert.equal(ok.status, 'succeeded', ok.error ?? '')
    // Names that only end the same way are not covered.
    await assert.rejects(() => set('notacme.example'), /Verify that you control/)
    await assert.rejects(() => set('acme.example.evil.test'), /Verify that you control/)

    // Another reseller cannot verify or remove this claim.
    const southPerson = await User.create({
      email: 'sam@southwind.example',
      password: PASSWORD,
      role: 'reseller',
      resellerId: w.south.id,
    })
    const south = actorFromUser(southPerson, 'ui')
    await assert.rejects(
      () => engine.request('domain.claim.remove', { claimId: claim.id }, south),
      /Not found/
    )
    await assert.rejects(
      () =>
        engine.request(
          'project.configure',
          { projectId: w.zetaSite.id, productionDomain: 'shop.acme.example' },
          south
        ),
      /Verify that you control/
    )
  })

  test('suspending a reseller suspends its customers and stops its people', async ({ assert }) => {
    const w = await world()
    // No projects, so suspending needs no agent to answer.
    await w.acmeSite.delete()
    const admin = actorFromUser(w.admin, 'ui')
    const beta = await Customer.create({
      name: 'Beta',
      packageId: w.northPkg.id,
      resellerId: w.north.id,
      status: 'active',
    })
    const own = await run('customer.suspend', { customerId: beta.id, reason: 'Unpaid' }, w.me)
    assert.equal(own.status, 'succeeded', own.error ?? '')

    const s = await run('reseller.suspend', { resellerId: w.north.id, reason: 'Overdue' }, admin)
    assert.equal(s.status, 'succeeded', s.error ?? '')
    await w.acme.refresh()
    assert.equal(w.acme.status, 'suspended')
    assert.isTrue(Boolean(w.acme.suspendedWithReseller))
    await assert.rejects(
      () => engine.request('customer.unsuspend', { customerId: w.acme.id }, w.me),
      /suspended/
    )
    const early = await run('customer.unsuspend', { customerId: w.acme.id }, admin)
    assert.equal(early.status, 'failed')
    assert.include(early.error!, 'Unsuspend Northwind first')

    const u = await run('reseller.unsuspend', { resellerId: w.north.id }, admin)
    assert.equal(u.status, 'succeeded', u.error ?? '')
    await w.acme.refresh()
    await beta.refresh()
    assert.equal(w.acme.status, 'active')
    // Suspended on its own before, so it stays suspended.
    assert.equal(beta.status, 'suspended')
  })

  test('white-label: the panel brand, a reseller brand for its people and customers', async ({
    assert,
  }) => {
    const w = await world()
    const admin = actorFromUser(w.admin, 'ui')
    await assert.rejects(
      () => engine.request('panel.brand.set', { brandName: 'Host Co', brandColor: 'red' }, admin),
      /Validation failure/
    )
    const svg = await run(
      'panel.brand.set',
      { brandName: 'Host Co', logo: 'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=' },
      admin
    )
    assert.equal(svg.status, 'failed')
    const fake = await run(
      'panel.brand.set',
      { brandName: 'Host Co', logo: 'data:image/png;base64,PGh0bWw+PC9odG1sPg==' },
      admin
    )
    assert.equal(fake.status, 'failed')
    assert.include(fake.error!, 'not the image type')

    const ok = await run(
      'panel.brand.set',
      {
        brandName: 'Host Co',
        brandColor: '#0f766e',
        logo: PNG,
        supportUrl: 'https://help.host.example',
      },
      admin
    )
    assert.equal(ok.status, 'succeeded', ok.error ?? '')
    settings.clearCache()
    const logo = await fetch(`${base()}/brand/logo`)
    assert.equal(logo.status, 200)
    assert.equal(logo.headers.get('content-type'), 'image/png')
    assert.equal(logo.headers.get('x-content-type-options'), 'nosniff')

    const mine = await run(
      'reseller.brand.set',
      { resellerId: w.north.id, brandName: 'Northwind Cloud', brandColor: '#1d4ed8' },
      w.me
    )
    assert.equal(mine.status, 'succeeded', mine.error ?? '')
    await assert.rejects(
      () => engine.request('reseller.brand.set', { resellerId: w.south.id, brandName: 'X' }, w.me),
      /Not found/
    )

    const brandOf = async (email: string) => {
      const go = await signIn(email)
      const page = await props(go('/settings', { headers: inertia }))
      return page.brand
    }
    const reseller = await brandOf(w.person.email)
    const customer = await brandOf(w.acmePerson.email)
    const ownCustomer = await brandOf(w.ownPerson.email)
    const staffBrand = await brandOf(w.admin.email)
    assert.equal(reseller.name, 'Northwind Cloud')
    assert.equal(customer.name, 'Northwind Cloud')
    assert.equal(customer.color, '#1d4ed8')
    assert.equal(ownCustomer.name, 'Host Co')
    assert.equal(staffBrand.name, 'Host Co')
  })

  test('reseller people: invited by staff, no API tokens or MCP', async ({ assert }) => {
    const w = await world()
    const staff = await signIn(w.admin.email)
    await staff(`/resellers/${w.north.id}`, { headers: inertia })
    const res = await staff(`/resellers/${w.north.id}/invites`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'new@northwind.example' }),
    })
    assert.equal(res.status, 302)
    const page = await props(staff(`/resellers/${w.north.id}`, { headers: inertia }))
    assert.deepEqual(
      page.invites.map((i: any) => i.email),
      ['new@northwind.example']
    )

    const token = await User.accessTokens.create(w.person, ['customers:read'])
    const bearer = { Authorization: `Bearer ${token.value!.release()}`, Accept: 'application/json' }
    const me = await fetch(`${base()}/api/v1/me`, { headers: bearer })
    assert.equal(me.status, 401)
  })
})
