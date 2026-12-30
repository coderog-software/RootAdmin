import { test } from '@japa/runner'
import { setTimeout as sleep } from 'node:timers/promises'
import { DateTime } from 'luxon'
import db from '@adonisjs/lucid/services/db'
import testUtils from '@adonisjs/core/services/test_utils'
import User from '#models/user'
import Server from '#models/server'
import Domain from '#models/domain'
import Mailbox from '#models/mailbox'
import MailAlias from '#models/mail_alias'
import MailDomain from '#models/mail_domain'
import MailServer from '#models/mail_server'
import engine from '#services/operation_engine'
import { actorFromUser } from '#services/actor'
import { checkDomainDns, checkHostDns, mailDns } from '#services/mail_dns'
import { MAIL_HASH, hashMailPassword } from '#services/mail_password'
import { expiredMailboxes } from '#services/mail'
import { ServerJobs } from '#services/server_jobs'
import { applyEdge } from '#services/edge'
import { PASSWORD, signIn } from '#tests/helpers/session'
import '#app/operations/index'

type AgentJob = { id: string; kind: string; args: any }

const IP = '203.0.113.9'
const KEY = 'MIIBIjANBgkqh'

/** DNS answers by "type name". Anything else does not exist. */
let zone: Record<string, any> = {}
const realResolver = mailDns.resolver
const lookup = (type: string) => async (name: string) => {
  const found = zone[`${type} ${name}`]
  if (found === 'fail') throw Object.assign(new Error('timeout'), { code: 'ETIMEOUT' })
  if (!found) throw Object.assign(new Error('none'), { code: 'ENOTFOUND' })
  return found
}
const fakeDns = () => ({
  resolve4: lookup('A'),
  resolveMx: lookup('MX'),
  resolveTxt: lookup('TXT'),
  resolveSrv: lookup('SRV'),
  reverse: lookup('PTR'),
})

let n = 0
async function world() {
  const server = new Server()
  server.merge({
    name: `mail-${++n}`,
    enrolledAt: DateTime.now(),
    lastSeenAt: DateTime.now(),
    remoteIp: IP,
    facts: JSON.stringify({ mailLatest: '1.4.0' }),
  })
  await server.save()
  const admin = await User.create({
    email: `mail${n}@example.com`,
    password: PASSWORD,
    role: 'admin',
    kind: 'human',
  })
  return { server, admin }
}
type World = Awaited<ReturnType<typeof world>>

const answers: Record<string, (args: any) => unknown> = {
  'mail.install': () => ({ installed: true }),
  'mail.status': () => ({
    installed: true,
    running: true,
    version: '1.4.0',
    latest: '1.4.0',
    queued: 0,
    port25: 'open',
    certificate: 'none',
  }),
  'mail.apply': (a) => ({
    dkim: KEY,
    usage: Object.fromEntries(a.mailboxes.map((b: any) => [b.id, 1048576])),
    changed: 1,
  }),
  'mail.remove': () => ({ removed: true }),
  'mail.stop': () => ({ stopped: true }),
  'edge.apply': () => ({}),
}

/** Take jobs off the queue and answer them, as the agent would, while `work` runs. */
async function withAgent(w: World, work: Promise<unknown>, fail?: string) {
  const jobs: AgentJob[] = []
  let busy = true
  const done = work.finally(() => (busy = false))
  while (busy) {
    for (const job of (await ServerJobs.claim(w.server)) as AgentJob[]) {
      jobs.push(job)
      if (fail === job.kind) await ServerJobs.complete(w.server, job.id, false, null, 'it broke')
      else await ServerJobs.complete(w.server, job.id, true, answers[job.kind]?.(job.args) ?? {})
    }
    await sleep(15)
  }
  await done
  return jobs
}

/** Run one operation as the admin. */
async function run(w: World, name: string, input: Record<string, unknown>, fail?: string) {
  const { operation } = await engine.request(name, input, actorFromUser(w.admin, 'ui'))
  const jobs = await withAgent(w, engine.drain(), fail)
  await operation.refresh()
  return {
    operation,
    jobs,
    result: operation.result ? JSON.parse(operation.result) : null,
    error: operation.error,
  }
}
const last = (jobs: AgentJob[], kind: string) => jobs.findLast((j) => j.kind === kind)?.args

/** A server with email and a domain that is on. */
async function ready() {
  const w = await world()
  const mail = await MailServer.create({
    serverId: w.server.id,
    hostname: 'mail.host.example',
    status: 'active',
  })
  const domain = await MailDomain.create({
    mailServerId: mail.id,
    name: 'acme.example',
    status: 'active',
    dkim: KEY,
  })
  return { ...w, mail, domain }
}
/** Why it failed. */
async function errorOf(work: ReturnType<typeof run>) {
  const { error } = await work
  return error ?? 'no error'
}
const create = (w: World, address: string) =>
  run(w, 'mail.mailbox.create', { address, password: 'first-password' })

test.group('Email (M21)', (group) => {
  group.each.setup(() => testUtils.db().withGlobalTransaction())
  group.each.setup(() => {
    zone = {}
    mailDns.resolver = fakeDns as typeof mailDns.resolver
    return () => {
      mailDns.resolver = realResolver
    }
  })

  test('turning email on installs it and gets its certificate through Caddy', async ({
    assert,
  }) => {
    const w = await world()
    zone = {
      'A mail.host.example': [IP],
      [`PTR ${IP}`]: ['mail.host.example'],
      'A 9.113.0.203.zen.spamhaus.org': ['127.255.255.254'],
    }
    const { operation, jobs } = await run(w, 'mail.server.install', {
      serverId: w.server.id,
      hostname: 'Mail.Host.example',
    })
    assert.equal(operation.status, 'succeeded', operation.error ?? '')
    assert.deepEqual(last(jobs, 'mail.install'), { hostname: 'mail.host.example' })
    assert.deepEqual(last(jobs, 'edge.apply').routes, [{ host: 'mail.host.example', mail: true }])
    const mail = await MailServer.findByOrFail('server_id', w.server.id)
    assert.equal(mail.status, 'active')
    const { dns } = JSON.parse(mail.checks!)
    assert.equal(dns.a.state, 'ok')
    assert.equal(dns.ptr.state, 'ok')
    assert.equal(dns.blocklist.state, 'unknown')

    const off = await run(w, 'mail.server.stop', { serverId: w.server.id })
    assert.equal(off.operation.status, 'succeeded')
    assert.deepEqual(last(off.jobs, 'edge.apply').routes, [])
  })

  test('email is refused where the agent does not allow it or the name is taken', async ({
    assert,
  }) => {
    const w = await world()
    const input = { serverId: w.server.id, hostname: 'mail.host.example' }
    await Domain.create({
      hostname: 'mail.host.example',
      upstream: '127.0.0.1:3000',
      serverId: w.server.id,
      status: 'active',
    })
    assert.match(await errorOf(run(w, 'mail.server.install', input)), /attached to an app/)
    w.server.facts = '{}'
    await w.server.save()
    assert.match(await errorOf(run(w, 'mail.server.install', input)), /does not allow email/)
    assert.isNull(await MailServer.findBy('server_id', w.server.id))
  })

  test('an app that has the mail name keeps it', async ({ assert }) => {
    const w = await ready()
    await Domain.create({
      hostname: 'mail.host.example',
      upstream: '127.0.0.1:3000',
      serverId: w.server.id,
      status: 'active',
    })
    const jobs = await withAgent(w, applyEdge(w.server.id, null as unknown as string))
    const { routes } = last(jobs, 'edge.apply')
    assert.lengthOf(routes, 1)
    assert.equal(routes[0].upstream, '127.0.0.1:3000')
  })

  test('a domain starts only when its MX record points here', async ({ assert }) => {
    const w = await ready()
    zone = { 'MX new.example': [{ exchange: 'mx.other.example', priority: 5 }] }
    const added = await run(w, 'mail.domain.add', { serverId: w.server.id, domain: 'new.example' })
    assert.equal(added.operation.status, 'succeeded', added.error ?? '')
    assert.isFalse(last(added.jobs, 'mail.apply').enabled)
    assert.equal(added.result.status, 'pending')
    const mx = added.result.records.find((r: any) => r.key === 'mx')
    assert.equal(mx.value, '10 mail.host.example')
    assert.equal(mx.check.state, 'wrong')
    assert.include(added.result.records.find((r: any) => r.key === 'dkim').value, `p=${KEY}`)

    zone = { 'MX new.example': [{ exchange: 'Mail.Host.example', priority: 10 }] }
    const checked = await run(w, 'mail.domain.check', { domain: 'new.example' })
    assert.isTrue(checked.result.started)
    assert.isTrue(last(checked.jobs, 'mail.apply').enabled)

    // Turned off by hand, a check does not turn it on again.
    await run(w, 'mail.domain.set', { domain: 'new.example', active: false })
    const again = await run(w, 'mail.domain.check', { domain: 'new.example' })
    assert.isFalse(last(again.jobs, 'mail.apply').enabled)
  })

  test('a password leaves the request only as a hash', async ({ assert }) => {
    const w = await ready()
    const { operation, jobs } = await create(w, 'Anna@acme.example')
    assert.equal(operation.status, 'succeeded', operation.error ?? '')
    const box = last(jobs, 'mail.apply').mailboxes[0]
    assert.equal(box.name, 'anna')
    assert.match(box.password_hash, MAIL_HASH)
    assert.equal(box.password_hash, await hashMailPassword('anna@acme.example', 'first-password'))
    assert.notEqual(
      box.password_hash,
      await hashMailPassword('bert@acme.example', 'first-password')
    )

    // Nowhere in the database, not even encrypted.
    const { default: encryption } = await import('@adonisjs/core/services/encryption')
    const row = await db.from('operations').where('id', operation.id).first()
    const kept = encryption.decrypt(JSON.parse(row.input).password.$enc)
    assert.equal(kept, box.password_hash)

    // Later changes do not send it again.
    const set = await run(w, 'mail.mailbox.set', { address: 'anna@acme.example', quotaMb: 500 })
    const sent = last(set.jobs, 'mail.apply').mailboxes[0]
    assert.equal(sent.quota_mb, 500)
    assert.notProperty(sent, 'password_hash')
    const saved = await Mailbox.findByOrFail('name', 'anna')
    assert.equal(Number(saved.usedBytes), 1048576)
  })

  test('addresses are used once, by a mailbox or an alias', async ({ assert }) => {
    const w = await ready()
    await create(w, 'anna@acme.example')
    await create(w, 'bert@acme.example')
    assert.match(await errorOf(create(w, 'anna@acme.example')), /already exists/)
    const alias = await run(w, 'mail.alias.set', {
      alias: 'sales@acme.example',
      mailbox: 'anna@acme.example',
    })
    assert.deepEqual(last(alias.jobs, 'mail.apply').mailboxes[0].aliases, ['sales'])
    assert.match(await errorOf(create(w, 'sales@acme.example')), /is an alias/)
    const clash = { alias: 'bert@acme.example', mailbox: 'anna@acme.example' }
    assert.match(await errorOf(run(w, 'mail.alias.set', clash)), /already exists/)
    const away = { alias: 'sales@other.example', mailbox: 'anna@acme.example' }
    assert.match(await errorOf(run(w, 'mail.alias.set', away)), /share a domain/)

    const moved = await run(w, 'mail.alias.set', {
      alias: 'sales@acme.example',
      mailbox: 'bert@acme.example',
    })
    const [anna, bert] = last(moved.jobs, 'mail.apply').mailboxes
    assert.deepEqual(anna.aliases, [])
    assert.deepEqual(bert.aliases, ['sales'])
    for (const bad of ['-a@acme.example', "o'x@acme.example"]) {
      assert.match(await errorOf(create(w, bad)), /not an address/)
    }
  })

  test('a deleted mailbox waits, frees its address and comes back', async ({ assert }) => {
    const w = await ready()
    await create(w, 'anna@acme.example')
    await run(w, 'mail.domain.set', { domain: 'acme.example', catchAll: 'anna@acme.example' })
    await run(w, 'mail.alias.set', { alias: 'info@acme.example', mailbox: 'anna@acme.example' })
    const gone = await run(w, 'mail.mailbox.delete', { address: 'anna@acme.example' })
    const sent = last(gone.jobs, 'mail.apply')
    assert.notProperty(sent, 'catch_all')
    assert.notProperty(sent, 'remove')
    assert.match(sent.mailboxes[0].name, /^deleted-[0-9a-f]{16}$/)
    assert.isFalse(sent.mailboxes[0].enabled)
    assert.lengthOf(await MailAlias.all(), 0)

    const id = gone.result.mailboxId
    await create(w, 'anna@acme.example')
    const blocked = await run(w, 'mail.mailbox.restore', { mailboxId: id })
    assert.match(blocked.error!, /already exists/)
    const second = await Mailbox.query().where('status', 'active').firstOrFail()
    await run(w, 'mail.mailbox.delete', { address: 'anna@acme.example' })
    const back = await run(w, 'mail.mailbox.restore', { mailboxId: id })
    assert.equal(back.operation.status, 'succeeded', back.error ?? '')
    const box = last(back.jobs, 'mail.apply').mailboxes.find((b: any) => b.id === id)
    assert.include(box, { name: 'anna', enabled: true })

    // Only deleted mailboxes go for good, and only when their time is up.
    const early = await run(w, 'mail.mailbox.purge', { mailboxId: id })
    assert.match(early.error!, /Delete the mailbox first/)
    assert.lengthOf(await expiredMailboxes(), 0)
    await Mailbox.query()
      .where('id', second.id)
      .update({ deleted_at: DateTime.now().minus({ days: 15 }).toSQL({ includeOffset: false }) })
    const expired = await expiredMailboxes()
    assert.deepEqual(
      expired.map((b) => b.id),
      [second.id]
    )
    const purged = await run(w, 'mail.mailbox.purge', { mailboxId: second.id })
    assert.deepEqual(last(purged.jobs, 'mail.apply').remove, [second.id])
    assert.isNull(await Mailbox.find(second.id))
  })

  test('a change the server missed is kept, shown and made up for', async ({ assert }) => {
    const w = await ready()
    await create(w, 'anna@acme.example')
    const failed = await run(
      w,
      'mail.mailbox.create',
      { address: 'bert@acme.example', password: 'first-password' },
      'mail.apply'
    )
    assert.match(failed.error!, /Saved, but the mail server did not take it: it broke/)
    await w.domain.refresh()
    assert.equal(w.domain.lastError, 'it broke')

    // Without its password the server cannot make it, so others are not held up.
    const set = await run(w, 'mail.mailbox.set', { address: 'anna@acme.example', enabled: false })
    assert.lengthOf(last(set.jobs, 'mail.apply').mailboxes, 1)
    const fixed = await run(w, 'mail.mailbox.password', {
      address: 'bert@acme.example',
      password: 'second-password',
    })
    assert.lengthOf(last(fixed.jobs, 'mail.apply').mailboxes, 2)
    await w.domain.refresh()
    assert.isNull(w.domain.lastError)
  })

  test('a domain goes only when its mailboxes are deleted', async ({ assert }) => {
    const w = await ready()
    await create(w, 'anna@acme.example')
    const kept = await run(w, 'mail.domain.remove', { domain: 'acme.example' })
    assert.match(kept.error!, /still has 1 mailboxes/)
    const { result } = await run(w, 'mail.mailbox.delete', { address: 'anna@acme.example' })
    const gone = await run(w, 'mail.domain.remove', { domain: 'acme.example' })
    assert.deepEqual(last(gone.jobs, 'mail.remove'), {
      domain: 'acme.example',
      mailboxes: [result.mailboxId],
    })
    assert.lengthOf(await Mailbox.all(), 0)
  })

  test('only admins see or change email', async ({ assert }) => {
    const w = await ready()
    const member = await User.create({
      email: `m${n}@example.com`,
      password: PASSWORD,
      role: 'member',
      kind: 'human',
    })
    for (const op of ['mail.list', 'mail.domain.check']) {
      await assert.rejects(() =>
        engine.request(op, { domain: 'acme.example' }, actorFromUser(member, 'ui'))
      )
    }
    const headers = {
      'X-Inertia': 'true',
      'X-Requested-With': 'XMLHttpRequest',
      'Accept': 'text/html',
    }
    const theirs = await signIn(member)
    const refused = await theirs('GET', '/email', undefined, headers)
    assert.notEqual(refused.status, 200)
    const mine = await signIn(w.admin)
    const { body: probe } = await mine('GET', '/email', undefined, headers)
    const version = (probe && probe.version) || ''
    const page = async (path: string) => {
      const res = await mine('GET', path, undefined, { ...headers, 'X-Inertia-Version': version })
      return res.body
    }
    const index = await page('/email')
    assert.equal(index.component, 'email/index')
    assert.equal(index.props.domains[0].name, 'acme.example')
    const show = await page(`/email/${w.domain.id}`)
    assert.equal(show.component, 'email/show')
    assert.lengthOf(show.props.domain.records, 6)
  })

  test('DNS checks tell right, wrong, missing and unknown apart', async ({ assert }) => {
    const host = 'mail.host.example'
    const check = () => checkDomainDns('acme.example', host, IP, KEY)
    zone = {
      'MX acme.example': [{ exchange: host, priority: 10 }],
      'TXT acme.example': [['other'], ['v=spf1 include:x.example mx ~all']],
      'TXT rootadmin._domainkey.acme.example': [['v=DKIM1; k=rsa; p=MIIB', 'IjANBgkqh']],
      'TXT _dmarc.acme.example': [['v=DMARC1; p=none']],
      'SRV _imaps._tcp.acme.example': [{ name: host, port: 993 }],
    }
    let c = await check()
    for (const k of ['mx', 'spf', 'dkim', 'dmarc', 'imaps'] as const) {
      assert.equal(c[k].state, 'ok', k)
    }
    assert.equal(c.submissions.state, 'missing')

    zone['TXT acme.example'] = [['v=spf1 mx -all'], ['v=spf1 -all']]
    zone['TXT rootadmin._domainkey.acme.example'] = [['v=DKIM1; p=OTHER']]
    zone['MX acme.example'] = 'fail'
    c = await check()
    assert.equal(c.spf.state, 'wrong')
    assert.equal(c.dkim.state, 'wrong')
    assert.equal(c.mx.state, 'unknown')
    zone['TXT acme.example'] = [[`v=spf1 ip4:${IP} -all`]]
    c = await check()
    assert.equal(c.spf.state, 'ok')

    zone = { [`A ${host}`]: ['198.51.100.1'], 'A 9.113.0.203.zen.spamhaus.org': ['127.0.0.4'] }
    const h = await checkHostDns(host, IP)
    assert.equal(h.a.state, 'wrong')
    assert.equal(h.ptr.state, 'missing')
    assert.equal(h.blocklist.state, 'listed')
  })
})
