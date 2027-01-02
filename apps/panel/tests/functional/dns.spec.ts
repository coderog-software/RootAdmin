import { test } from '@japa/runner'
import testUtils from '@adonisjs/core/services/test_utils'
import { DateTime } from 'luxon'
import Build from '#models/build'
import Connection from '#models/connection'
import Domain from '#models/domain'
import MailDomain from '#models/mail_domain'
import OperationModel from '#models/operation'
import Project from '#models/project'
import User from '#models/user'
import { actorFromUser } from '#services/actor'
import { timeToLook } from '#services/dns'
import {
  PROVIDERS,
  PROVIDER_IDS,
  type ProviderId,
  quoteTxt,
  unquoteTxt,
} from '#services/dns_providers'
import { mailDns } from '#services/mail_dns'
import engine from '#services/operation_engine'
import scheduler from '#services/scheduler'
import { LOGINS, fakeDns } from '#tests/helpers/dns'
import { IP, KEY, type World, errorOf, page, ready, run, withAgent } from '#tests/helpers/mail'
import '#app/operations/index'

const LONG = `v=DKIM1; k=rsa; p=${'A1b+/'.repeat(80)}`

/** What public DNS answers. */
const seen: { mx: { exchange: string; priority: number }[]; a: string[] } = { mx: [], a: [] }
const nothing = () => Promise.reject(Object.assign(new Error('none'), { code: 'ENODATA' }))

let dns: ReturnType<typeof fakeDns>
const connect = (w: World, input: object = {}) =>
  run(w, 'connection.set', { provider: 'cloudflare', ...LOGINS.cloudflare, ...input })
const at = (name: string, type: string) =>
  dns.records.filter((r) => r.name === name && r.type === type)

test.group('DNS providers', (group) => {
  group.each.setup(() => testUtils.db().withGlobalTransaction())
  group.each.setup(() => {
    dns = fakeDns()
    seen.mx = []
    seen.a = []
    const real = mailDns.resolver
    mailDns.resolver = () =>
      ({
        resolveMx: async () => (seen.mx.length ? seen.mx : nothing()),
        resolve4: async () => (seen.a.length ? seen.a : nothing()),
        resolveTxt: nothing,
        resolveSrv: nothing,
        reverse: nothing,
      }) as never
    return () => {
      dns.restore()
      mailDns.resolver = real
    }
  })

  test('TXT values survive quoting', ({ assert }) => {
    for (const text of [LONG, 'v=spf1 mx ~all', 'say "hi" \\ there', '']) {
      assert.equal(unquoteTxt(quoteTxt(text)), text)
    }
    for (const [, piece] of quoteTxt(LONG).matchAll(/"([^"]*)"/g)) {
      assert.isAtMost(piece.length, 255)
    }
    assert.equal(unquoteTxt('plain'), 'plain')
  })

  for (const id of PROVIDER_IDS) {
    test(`${id}: reads, adds and changes records`, async ({ assert }) => {
      const api = PROVIDERS[id as ProviderId].open(async () => LOGINS[id])
      const zones = await api.zones()
      const zone = zones.find((z) => z.name === 'acme.example')!
      assert.isTrue(zone.active)
      assert.equal(zones.filter((z) => z.name === 'acme.example').length, 1)

      const values = async (name: string, type: string) => {
        const list = await api.records(zone, name)
        return list.filter((r) => r.type === type).map((r) => r.value)
      }
      const wants = [
        { name: 'acme.example', type: 'MX', value: '10 mail.host.example' },
        { name: 'acme.example', type: 'TXT', value: 'v=spf1 include:other.example ~all' },
        { name: 'acme.example', type: 'TXT', value: 'site-verification=1' },
        { name: 'k._domainkey.acme.example', type: 'TXT', value: LONG },
        { name: '_imaps._tcp.acme.example', type: 'SRV', value: '0 1 993 mail.host.example' },
        { name: '*.pre.acme.example', type: 'A', value: IP },
        { name: 'www.acme.example', type: 'CNAME', value: 'old.example' },
      ] as const
      assert.deepEqual(await api.records(zone, 'acme.example'), [])
      for (const w of wants) await api.change(zone, [], w)
      for (const w of wants) assert.include(await values(w.name, w.type), w.value)

      // One of two TXT records changes, the other stays.
      const top = await api.records(zone, 'acme.example')
      const spf = top.filter((r) => /spf1/.test(r.value))
      const next = 'v=spf1 mx include:other.example ~all'
      await api.change(zone, spf, { name: 'acme.example', type: 'TXT', value: next })
      assert.sameMembers(await values('acme.example', 'TXT'), ['site-verification=1', next])

      // An address takes the place of a CNAME.
      const cname = await api.records(zone, 'www.acme.example')
      await api.change(zone, cname, { name: 'www.acme.example', type: 'A', value: IP })
      assert.deepEqual(await values('www.acme.example', 'A'), [IP])
      assert.deepEqual(await values('www.acme.example', 'CNAME'), [])

      const locked = PROVIDERS[id as ProviderId].open(async () => ({ token: 'wrong', keyId: 'no' }))
      await assert.rejects(() => locked.zones(), /refused the login|answered 400: Invalid API key/)
    })
  }

  test('a CNAME comes back when its replacement is refused', async ({ assert }) => {
    const api = PROVIDERS.cloudflare.open(async () => LOGINS.cloudflare)
    const [zone] = await api.zones()
    const name = 'www.acme.example'
    dns.records.push({ id: 'c1', type: 'CNAME', name, content: 'old.example', proxied: true })
    dns.failNext = true
    const old = await api.records(zone, name)
    await assert.rejects(() => api.change(zone, old, { name, type: 'A', value: IP }), /500/)
    assert.containSubset(at(name, 'CNAME'), [{ content: 'old.example', proxied: true }])
  })

  test('a login is tried, stored encrypted and never shown', async ({ assert }) => {
    const w = await ready()
    assert.match(await errorOf(connect(w, { token: 'wrong-token-9' })), /refused the login/)
    assert.match(await errorOf(connect(w, { token: undefined })), /Enter the API token/)
    assert.match(await errorOf(connect(w, { provider: 'porkbun' })), /Enter the API key/)
    assert.lengthOf(await Connection.all(), 0)

    const { operation, result } = await connect(w)
    assert.deepEqual(result.domains, ['acme.example', 'new.example'])
    const row = await Connection.firstOrFail()
    const shown = JSON.stringify(await page(w, '/connections'))
    assert.include(shown, 'acme.example')
    for (const text of [operation.input, operation.result, row.credential, shown]) {
      assert.notInclude(text ?? '', LOGINS.cloudflare.token)
    }
    // A new login that does not work leaves the old one.
    const again = run(w, 'connection.set', { connectionId: row.id, token: 'wrong-token-9' })
    assert.match(await errorOf(again), /refused the login/)
    await row.refresh()
    assert.equal(row.revealCredential().token, LOGINS.cloudflare.token)
    await run(w, 'connection.set', { connectionId: row.id, auto: false })
    await row.refresh()
    assert.isFalse(Boolean(row.auto))
    assert.equal(row.revealCredential().token, LOGINS.cloudflare.token)
  })

  test('a new mail domain gets its records, and starts once they are seen', async ({ assert }) => {
    const w = await ready('mail.acme.example', 'other.example')
    await connect(w)
    const { result } = await run(w, 'mail.domain.add', {
      serverId: w.server.id,
      domain: 'acme.example',
    })
    assert.match(result.note, /being added at Cloudflare/)
    await withAgent(w, engine.drain())
    assert.containSubset(at('acme.example', 'MX'), [{ content: 'mail.acme.example', priority: 10 }])
    assert.equal(at('acme.example', 'TXT')[0].content, '"v=spf1 mx ~all"')
    assert.include(at('rootadmin._domainkey.acme.example', 'TXT')[0].content, `p=${KEY}`)
    assert.lengthOf(at('_dmarc.acme.example', 'TXT'), 1)
    assert.containSubset(at('_imaps._tcp.acme.example', 'SRV'), [
      { data: { priority: 0, weight: 1, port: 993, target: 'mail.acme.example' } },
    ])
    const op = await OperationModel.query().where('name', 'dns.records.add').firstOrFail()
    assert.equal(op.actorName, 'Automatic DNS')

    // Running it again changes nothing.
    const writes = () => dns.calls.filter((c) => c.method !== 'GET').length
    const before = writes()
    const again = await run(w, 'dns.records.add', { domain: 'acme.example' })
    assert.deepEqual(again.result.added, [])
    assert.equal(writes(), before)

    const domain = await MailDomain.findByOrFail('name', 'acme.example')
    assert.equal(domain.status, 'pending')
    const added = domain.dnsAddedAt!
    assert.equal(await scheduler.dns(added.plus({ minutes: 1 }).toJSDate()), 0)
    seen.mx = [{ exchange: 'mail.acme.example', priority: 10 }]
    assert.equal(await scheduler.dns(added.plus({ minutes: 3 }).toJSDate()), 0)
    assert.equal(await scheduler.dns(added.plus({ minutes: 4 }).toJSDate()), 1)
    await withAgent(w, engine.drain())
    await domain.refresh()
    assert.equal(domain.status, 'active')
  })

  test('records that exist stay until someone asks', async ({ assert }) => {
    const w = await ready('mail.host.example')
    dns.records = [
      { id: 'm1', type: 'MX', name: 'acme.example', content: 'mx1.old.example', priority: 1 },
      { id: 'm2', type: 'MX', name: 'acme.example', content: 'mx2.old.example', priority: 5 },
      { id: 't1', type: 'TXT', name: 'acme.example', content: '"v=spf1 include:old.example -all"' },
      { id: 't2', type: 'TXT', name: 'acme.example', content: '"verify=1"' },
      { id: 'd1', type: 'CNAME', name: '_dmarc.acme.example', content: 'd.old.example' },
    ]
    const old = structuredClone(dns.records)
    await connect(w)
    const add = await run(w, 'dns.records.add', { domain: 'acme.example' })
    assert.sameMembers(add.result.left, ['mx', 'spf', 'dmarc'])
    assert.includeDeepMembers(dns.records, old)

    const blocked = run(w, 'dns.records.replace', { domain: 'acme.example', record: 'dmarc' })
    assert.match(await errorOf(blocked), /CNAME is at this name/)

    const mx = await run(w, 'dns.records.replace', { domain: 'acme.example', record: 'mx' })
    assert.deepEqual(mx.result.before, ['1 mx1.old.example', '5 mx2.old.example'])
    assert.lengthOf(at('acme.example', 'MX'), 1)
    assert.containSubset(at('acme.example', 'MX'), [{ content: 'mail.host.example' }])

    await run(w, 'dns.records.replace', { domain: 'acme.example', record: 'spf' })
    assert.sameMembers(
      at('acme.example', 'TXT').map((r) => r.content),
      ['"v=spf1 mx include:old.example -all"', '"verify=1"']
    )
  })

  test('a mail server name must not go through a proxy; a site may', async ({ assert }) => {
    const w = await ready('mail.acme.example', 'other.example')
    await connect(w, { auto: false })
    const name = 'mail.acme.example'
    dns.records = [
      { id: 'a1', type: 'A', name, content: IP, proxied: true },
      { id: 'a2', type: 'A', name: 'www.acme.example', content: '192.0.2.1', proxied: true },
    ]
    const check = await run(w, 'dns.records.check', { domain: name })
    assert.equal(check.result.records[0].state, 'wrong')
    await run(w, 'dns.records.replace', { domain: name, record: 'a' })
    assert.containSubset(at(name, 'A'), [{ content: IP, proxied: false }])

    await run(w, 'domain.attach', {
      serverId: w.server.id,
      hostname: 'www.acme.example',
      upstream: '127.0.0.1:3000',
    })
    // Not automatic here, and never over what is there.
    assert.equal(at('www.acme.example', 'A')[0].content, '192.0.2.1')
    await run(w, 'dns.records.replace', { domain: 'www.acme.example', record: 'a' })
    assert.containSubset(at('www.acme.example', 'A'), [{ content: IP, proxied: true }])
  })

  test('a site gets its record, a name that is not ours does not', async ({ assert }) => {
    const w = await ready()
    await connect(w)
    await run(w, 'domain.attach', {
      serverId: w.server.id,
      hostname: 'app.acme.example',
      upstream: '127.0.0.1:3000',
    })
    await withAgent(w, engine.drain())
    assert.containSubset(at('app.acme.example', 'A'), [{ content: IP, proxied: false }])
    const site = await Domain.findByOrFail('hostname', 'app.acme.example')
    assert.isString(JSON.parse(site.dns!).addedAt)
    seen.a = [IP]
    await scheduler.dns(DateTime.now().plus({ minutes: 2 }).toJSDate())

    const other = run(w, 'dns.records.add', { domain: 'unknown.acme.example' })
    assert.match(await errorOf(other), /is not a site, mail domain or mail server here/)
    const far = await Domain.create({
      hostname: 'far.example',
      serverId: w.server.id,
      upstream: '127.0.0.1:1',
      status: 'active',
    })
    const nobody = run(w, 'dns.records.add', { domain: far.hostname })
    assert.match(await errorOf(nobody), /None of the connected DNS providers/)
  })

  test('deployed sites get a record, previews one for all, customers none', async ({ assert }) => {
    const w = await ready()
    await connect(w)
    const pkg = await run(w, 'package.set', { name: 'Starter' })
    const customer = await run(w, 'customer.set', {
      name: 'Shop',
      packageId: pkg.result.packageId,
    })
    assert.isNull(customer.error)
    const deploy = async (name: string, environment: string, customerId: string | null) => {
      const project = await Project.create({
        name,
        slug: name,
        repoUrl: 'https://github.com/acme/site.git',
        branch: 'main',
        serverId: w.server.id,
        productionDomain: `${name}.acme.example`,
        previewDomain: `${name}-pre.acme.example`,
        webhookSecret: 'x',
        customerId,
      })
      const build = await Build.create({
        projectId: project.id,
        number: 1,
        status: 'succeeded',
        trigger: 'manual',
        branch: 'feat',
        framework: 'node',
        image: `rootadmin/${name}:1`,
      })
      const out = await run(w, 'project.deploy', {
        projectId: project.id,
        buildId: build.id,
        environment,
      })
      assert.isNull(out.error)
      await withAgent(w, engine.drain())
    }
    await deploy('one', 'production', null)
    await deploy('two', 'preview', null)
    await deploy('three', 'production', customer.result.customerId)
    assert.sameMembers(
      dns.records.map((r) => r.name),
      ['one.acme.example', '*.two-pre.acme.example']
    )
  })

  test('only admins get near it', async ({ assert }) => {
    const w = await ready()
    for (const role of ['member', 'viewer']) {
      const user = await User.create({
        email: `${role}-dns@example.com`,
        password: 'long-password-1',
        role,
        kind: 'human',
      })
      const asked = (name: string, input: object) =>
        engine.request(name, input as never, actorFromUser(user, 'ui'))
      await assert.rejects(() => asked('connection.set', LOGINS.cloudflare))
      await assert.rejects(() => asked('dns.records.check', { domain: 'acme.example' }))
    }
    assert.exists(w)
  })

  test('looks often at first, then less', ({ assert }) => {
    const t = DateTime.fromISO('2027-01-01T00:00:00Z')
    const hits = Array.from({ length: 1500 }, (_, m) => m).filter((m) =>
      timeToLook(t, t.plus({ minutes: m }))
    )
    assert.deepEqual(hits, [1, 2, 4, 8, 15, 30, 60, 120, 240, 480, 960, 1440])
  })
})
