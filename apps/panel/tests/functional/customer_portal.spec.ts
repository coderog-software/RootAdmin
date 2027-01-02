import { test } from '@japa/runner'
import { DateTime } from 'luxon'
import testUtils from '@adonisjs/core/services/test_utils'
import router from '@adonisjs/core/services/router'
import env from '#start/env'
import User from '#models/user'
import Server from '#models/server'
import Project from '#models/project'
import Build from '#models/build'
import CronJob from '#models/cron_job'
import Addon from '#models/addon'
import Customer from '#models/customer'
import Package from '#models/package'
import Secret from '#models/secret'
import Invite from '#models/invite'
import engine from '#services/operation_engine'
import { actorFromUser } from '#services/actor'
import { CUSTOMER_ROUTES } from '#middleware/customer_gate_middleware'
import '#app/operations/index'

const PASSWORD = 'a-long-passphrase'
const base = () => `http://${env.get('HOST')}:${env.get('PORT')}`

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

async function statusOf(pending: Promise<Response>) {
  const res = await pending
  return res.status
}

const inertia = {
  'X-Inertia': 'true',
  'X-Inertia-Version': '1',
  'Accept': 'text/html, application/json',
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
  const admin = await User.create({ email: 'admin@example.com', password: PASSWORD, role: 'owner' })
  const pkg = await Package.create({ name: 'Starter', copyMemoryMb: 256, copyCpus: 1 })
  const acme = await Customer.create({ name: 'Acme', packageId: pkg.id, status: 'active' })
  const other = await Customer.create({ name: 'Other', packageId: pkg.id, status: 'active' })
  const project = (name: string, customerId: string | null) =>
    Project.create({
      name,
      slug: name.toLowerCase(),
      repoUrl: `https://github.com/x/${name.toLowerCase()}.git`,
      branch: 'main',
      serverId: server.id,
      replicas: 1,
      memoryMb: customerId ? 256 : null,
      cpus: customerId ? 1 : null,
      webhookSecret: 'x'.repeat(32),
      customerId,
    })
  const mine = await project('Mine', acme.id)
  const theirs = await project('Theirs', other.id)
  const providers = await project('Provider', null)
  const build = (p: Project) =>
    Build.create({
      projectId: p.id,
      number: 1,
      status: 'succeeded',
      trigger: 'manual',
      branch: 'main',
      image: 'x:1',
    })
  const theirBuild = await build(theirs)
  const addon = (name: string, customerId: string | null) =>
    Addon.create({
      serverId: server.id,
      name,
      slug: name.toLowerCase(),
      kind: 'postgres',
      version: '18',
      container: `ra-addon-${name.toLowerCase()}`,
      port: 5432,
      status: 'running',
      secrets: '{}',
      customerId,
    } as any)
  const myDb = await addon('MyDb', acme.id)
  const theirDb = await addon('TheirDb', other.id)
  const theirCron = await CronJob.create({
    projectId: theirs.id,
    name: 'nightly',
    schedule: '@daily',
    command: '["true"]',
    timeoutSeconds: 60,
    enabled: true,
  })
  const person = await User.create({
    email: 'jo@acme.example',
    password: PASSWORD,
    role: 'customer',
    customerId: acme.id,
  })
  return {
    server,
    admin,
    acme,
    other,
    mine,
    theirs,
    providers,
    theirBuild,
    myDb,
    theirDb,
    theirCron,
    person,
  }
}

test.group('Customer portal isolation (M17)', (group) => {
  group.each.setup(() => testUtils.db().withGlobalTransaction())

  test('every staff page and action is closed to a customer account', async ({ assert }) => {
    const w = await world()
    const go = await signIn(w.person.email)
    // The two /oauth pieces here are for apps, not people: they never read the session.
    const skip =
      /^\/(\.well-known|oauth\/token|api|agent|hooks|mcp|login|setup|invite|brand)\b|^\/$/
    let checked = 0
    for (const route of Object.values(router.toJSON()).flat()) {
      if (skip.test(route.pattern) || CUSTOMER_ROUTES.has(route.name ?? '')) continue
      // Fill each parameter with a value its matcher accepts, so the request
      // reaches the gate instead of a 404 from the router.
      const matchers: Record<string, { match?: RegExp }> = route.matchers ?? {}
      const path = route.pattern.replace(/:([a-zA-Z]+)/g, (_m: string, name: string) => {
        if (name === 'kind') return 'deployment'
        const match = matchers[name]?.match
        if (match instanceof RegExp && !match.test(w.mine.id)) return '1'
        return name === 'id' ? w.mine.id : '1'
      })
      for (const method of route.methods.filter((m) => m !== 'HEAD')) {
        const res = await go(path, {
          method,
          headers: { 'Content-Type': 'application/json' },
          body: method === 'GET' ? undefined : '{}',
        })
        if (method === 'GET') {
          assert.equal(res.status, 302, `${method} ${route.pattern}`)
          assert.equal(res.headers.get('location'), '/portal', `${method} ${route.pattern}`)
        } else {
          assert.equal(res.status, 403, `${method} ${route.pattern}`)
        }
        checked++
      }
    }
    assert.isAbove(checked, 50)

    // Inertia page visits are sent to the portal too, not answered with JSON.
    const visit = await go('/servers', { headers: inertia })
    assert.equal(visit.headers.get('location'), '/portal')

    // The portal itself works, and staff are sent away from it.
    assert.equal(await statusOf(go('/portal', { headers: inertia })), 200)
    const staff = await signIn(w.admin.email)
    const away = await staff('/portal')
    assert.equal(away.headers.get('location'), '/overview')
  })

  test('the portal shows only the customer own projects, builds and requests', async ({
    assert,
  }) => {
    const w = await world()
    const go = await signIn(w.person.email)
    const page = await go('/portal', { headers: inertia })
    const props = ((await page.json()) as any).props
    assert.deepEqual(
      props.projects.map((p: any) => p.name),
      ['Mine']
    )
    assert.deepEqual(
      props.addons.map((a: any) => a.name),
      ['MyDb']
    )

    const own = await go(`/portal/projects/${w.mine.id}`, { headers: inertia })
    assert.equal(own.status, 200)
    for (const path of [
      `/portal/projects/${w.theirs.id}`,
      `/portal/projects/${w.providers.id}`,
      `/portal/builds/${w.theirBuild.id}/log`,
    ]) {
      assert.equal(await statusOf(go(path, { headers: inertia })), 404, path)
    }
    const theirs = await engine.request(
      'server.ping',
      { serverId: w.server.id },
      actorFromUser(w.admin, 'ui')
    )
    assert.equal(
      await statusOf(go(`/portal/operations/${theirs.operation.id}`, { headers: inertia })),
      404
    )
  })

  test('operations: an allow-list, allowed fields only, and only the customer own ids', async ({
    assert,
  }) => {
    const w = await world()
    const me = actorFromUser(w.person, 'ui')
    assert.equal(me.customerId, w.acme.id)
    const refused = async (name: string, input: Record<string, unknown>, why: RegExp) =>
      assert.rejects(() => engine.request(name, input, me), why)

    await refused('server.ping', { serverId: w.server.id }, /Not available/)
    await refused('secret.set', { name: 'X', value: 'y' }, /Not available/)
    await refused(
      'project.create',
      { name: 'New', repoUrl: 'https://github.com/x/y.git', branch: 'main', serverId: w.server.id },
      /Not available/
    )
    await refused('customer.unsuspend', { customerId: w.acme.id }, /Not available/)
    await refused('project.scale', { projectId: w.theirs.id, replicas: 2 }, /Not found/)
    await refused('project.scale', { projectId: w.providers.id, replicas: 2 }, /Not found/)
    await refused(
      'project.configure',
      { projectId: w.mine.id, productionDomain: 'bank.example.com' },
      /cannot set productionDomain/
    )
    await refused(
      'project.deploy',
      { projectId: w.mine.id, buildId: w.theirBuild.id, environment: 'production' },
      /Not found/
    )
    await refused('addon.link', { addonId: w.myDb.id, projectId: w.theirs.id }, /Not found/)
    await refused('addon.link', { addonId: w.theirDb.id, projectId: w.mine.id }, /Not found/)
    await refused('project.cron.run', { cronJobId: w.theirCron.id }, /Not found/)

    const ok = await engine.request(
      'project.configure',
      { projectId: w.mine.id, healthPath: '/up' },
      me
    )
    await engine.drain()
    await ok.operation.refresh()
    assert.equal(ok.operation.status, 'succeeded')
  })

  test('a customer project sees only its own secrets, never the provider shared ones', async ({
    assert,
  }) => {
    const w = await world()
    const admin = actorFromUser(w.admin, 'ui')
    for (const input of [
      { name: 'STRIPE_KEY', value: 'sk_provider' },
      { name: 'APP_SECRET', value: 'acme-only', projectId: w.mine.id },
    ]) {
      await engine.request('secret.set', input, admin)
      await engine.drain()
    }
    const visible = await Secret.visibleTo(w.mine.id)
    assert.deepEqual([...visible.keys()], ['APP_SECRET'])
    const providerSecrets = await Secret.visibleTo(w.providers.id)
    assert.includeMembers([...providerSecrets.keys()], ['STRIPE_KEY'])

    const { operation } = await engine.request(
      'project.env.set',
      {
        projectId: w.mine.id,
        environment: 'production',
        key: 'STRIPE',
        value: '${secret:STRIPE_KEY}',
      },
      actorFromUser(w.person, 'ui')
    )
    await engine.drain()
    await operation.refresh()
    assert.equal(operation.status, 'failed')
    assert.include(operation.error!, 'not in the vault')
  })

  test('no API tokens or MCP for customer accounts, and they stay off the team page', async ({
    assert,
  }) => {
    const w = await world()
    const token = await User.accessTokens.create(w.person, ['projects:read'])
    const bearer = { Authorization: `Bearer ${token.value!.release()}`, Accept: 'application/json' }
    assert.equal(await statusOf(fetch(`${base()}/api/v1/me`, { headers: bearer })), 401)
    const mcp = await fetch(`${base()}/mcp`, {
      method: 'POST',
      headers: { ...bearer, 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    })
    assert.equal(mcp.status, 403)

    const staff = await signIn(w.admin.email)
    const team = await staff('/settings/team', { headers: inertia })
    const people = ((await team.json()) as any).props.people.map((p: any) => p.email)
    assert.notInclude(people, w.person.email)
    const promote = await staff(`/settings/team/${w.person.id}/role`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ role: 'admin' }),
    })
    assert.equal(promote.status, 404)
    await w.person.refresh()
    assert.equal(w.person.role, 'customer')
  })

  test('an invite from the customer page makes a portal account', async ({ assert }) => {
    const w = await world()
    const staff = await signIn(w.admin.email)
    const res = await staff(`/customers/${w.acme.id}/invites`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'sam@acme.example' }),
    })
    assert.equal(res.status, 302)
    const invite = await Invite.query().where('email', 'sam@acme.example').firstOrFail()
    assert.equal(invite.customerId, w.acme.id)
    assert.equal(invite.role, 'customer')

    // Accept with a known token.
    const token = 'known-token-for-the-test-1234567890'
    invite.tokenHash = Invite.hashToken(token)
    await invite.save()
    const go = browser()
    await go(`/invite/${token}`)
    const accepted = await go(`/invite/${token}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fullName: 'Sam',
        password: PASSWORD,
        password_confirmation: PASSWORD,
      }),
    })
    assert.equal(accepted.status, 302)
    const sam = await User.findByOrFail('email', 'sam@acme.example')
    assert.equal(sam.customerId, w.acme.id)
    assert.equal(sam.role, 'customer')
    const landing = await go('/overview')
    assert.equal(landing.headers.get('location'), '/portal')
  })
})
