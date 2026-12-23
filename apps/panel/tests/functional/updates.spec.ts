import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from '@japa/runner'
import { DateTime } from 'luxon'
import testUtils from '@adonisjs/core/services/test_utils'
import env from '#start/env'
import User from '#models/user'
import Server from '#models/server'
import Operation from '#models/operation'
import engine, { OperationEngine } from '#services/operation_engine'
import { actorFromUser } from '#services/actor'
import { settings } from '#services/settings'
import {
  availableUpdate,
  channel,
  checkReleases,
  checkWhenDue,
  lastCheck,
  newReleases,
  newer,
  parseReleases,
  paths,
  saveUpdateSettings,
  setRunningVersion,
  updateAgents,
} from '#services/updates'
import { PASSWORD, pageFrom, signIn } from '#tests/helpers/session'
import '#app/operations/index'

const base = () => `http://${env.get('HOST')}:${env.get('PORT')}`
const agentApi = (path: string, token: string, body?: unknown) =>
  fetch(`${base()}/agent/v1${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: {
      'Accept': 'application/json',
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${token}`,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
type AgentJob = { id: string; kind: string; args: Record<string, unknown> }

let n = 0
const user = (role: string) =>
  User.create({ email: `upd${++n}@example.com`, password: PASSWORD, role, kind: 'human' })

async function server(agentVersion: string, facts: Record<string, unknown>) {
  const s = new Server()
  s.merge({
    name: `srv-${++n}`,
    enrolledAt: DateTime.now(),
    lastSeenAt: DateTime.now(),
    agentVersion,
    facts: JSON.stringify({ arch: 'amd64', agentVersion, ...facts }),
  })
  await s.save()
  const token = s.issueAgentToken()
  await s.save()
  return { server: s, token }
}

async function offered() {
  const update = await availableUpdate()
  return update?.version
}

/** Take the next job as the agent would. */
async function nextJob(token: string) {
  for (let i = 0; i < 20; i++) {
    const res = await agentApi('/jobs', token)
    const job = ((await res.json()) as { jobs?: AgentJob[] }).jobs?.[0]
    if (job) return job
  }
  throw new Error('no job')
}

const gh = (tag: string, extra = {}) => ({
  tag_name: tag,
  draft: false,
  published_at: '2026-12-20T00:00:00Z',
  body: `Notes for ${tag}`,
  html_url: `https://github.com/x/y/releases/tag/${tag}`,
  ...extra,
})

let dir = ''
let answer: { status: number; body: unknown } = { status: 200, body: [] }
let asked: { url: string; headers: Record<string, unknown> }[] = []

const status = (s: Record<string, string>) =>
  writeFile(
    paths.status,
    Object.entries(s)
      .map(([k, v]) => `${k}=${v}\n`)
      .join('')
  )
const nowIso = () => DateTime.utc().startOf('second').toISO({ suppressMilliseconds: true })!

test.group('Updates', (group) => {
  group.setup(async () => {
    const http = createServer((req, res) => {
      asked.push({ url: req.url!, headers: req.headers })
      res.writeHead(answer.status, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify(answer.body))
    })
    await new Promise<void>((r) => http.listen(0, '127.0.0.1', r))
    env.set('UPDATE_API_URL', `http://127.0.0.1:${(http.address() as AddressInfo).port}/releases`)
    const original = { ...paths }
    const database = env.get('DB_CONNECTION')
    return () => {
      Object.assign(paths, original)
      env.set('DB_CONNECTION', database as never)
      env.set('UPDATE_API_URL', undefined as never)
      http.close()
    }
  })
  group.each.setup(() => testUtils.db().withGlobalTransaction())
  group.each.setup(async () => {
    dir = await mkdtemp(join(tmpdir(), 'ra-updates-'))
    paths.release = join(dir, 'release')
    paths.status = join(dir, 'update-status')
    await writeFile(paths.release, 'VERSION=0.2.0\nCHANNEL=stable\n')
    setRunningVersion('0.2.0')
    // One-click updates depend on this setting; the suite also runs on Postgres.
    env.set('DB_CONNECTION', 'sqlite')
    settings.clearCache()
    asked = []
    answer = {
      status: 200,
      body: [
        gh('v0.2.1'),
        gh('v0.4.0-beta.2'),
        gh('v0.3.0'),
        gh('v0.4.0-beta.10'),
        gh('v0.1.0'),
        gh('v0.9.0', { draft: true }),
        gh('nightly'),
      ],
    }
    return async () => {
      setRunningVersion(undefined)
      settings.clearCache()
      await rm(dir, { recursive: true, force: true })
    }
  })

  test('orders versions, a beta before its release', ({ assert }) => {
    assert.isTrue(newer('0.10.0', '0.9.9'))
    assert.isTrue(newer('0.2.0', 'v0.2.0-beta.12'))
    assert.isTrue(newer('0.2.0-beta.10', '0.2.0-beta.9'))
    assert.isFalse(newer('0.2.0-beta.1', '0.2.0'))
    assert.isFalse(newer('0.2.0', '0.2.0'))
    assert.isFalse(newer('0.2.0', 'dev'))
    assert.throws(() => parseReleases({ message: 'rate limited' }))
  })

  test('offers the highest release of the channel', async ({ assert }) => {
    await checkReleases()
    assert.equal(await offered(), '0.3.0')
    const [newest] = await newReleases()
    assert.equal(newest.notes, 'Notes for v0.3.0')
    await writeFile(paths.release, 'VERSION=0.2.0\nCHANNEL=beta\n')
    assert.equal(await offered(), '0.4.0-beta.10')
    setRunningVersion('0.4.0')
    assert.isNull(await availableUpdate())
    // The request says nothing about this panel.
    assert.equal(asked[0].url, '/releases?per_page=50')
    assert.equal(asked[0].headers['user-agent'], 'RootAdmin-Updates/1')
    assert.notInclude(JSON.stringify(asked[0].headers), '0.2.0')
  })

  test('without the installer the channel comes from the version', async ({ assert }) => {
    paths.release = join(dir, 'missing')
    assert.equal(await channel(), 'stable')
    setRunningVersion('0.2.0-beta.1')
    assert.equal(await channel(), 'beta')
  })

  test('checks twice a day, retries failures sooner, and can be off', async ({ assert }) => {
    const t = DateTime.now()
    assert.isTrue(await checkWhenDue(t))
    assert.isFalse(await checkWhenDue(t.plus({ hours: 11 })))
    answer = { status: 403, body: { message: 'rate limited' } }
    assert.isTrue(await checkWhenDue(t.plus({ hours: 12 })))
    const failed = await lastCheck()
    assert.match(failed!.error!, /403/)
    // What was known stays known.
    assert.equal(await offered(), '0.3.0')
    assert.isFalse(await checkWhenDue(t.plus({ hours: 12, minutes: 30 })))
    assert.isTrue(await checkWhenDue(t.plus({ hours: 13 })))
    await saveUpdateSettings({ autoCheck: false, updateAgents: true })
    assert.isFalse(await checkWhenDue(t.plus({ days: 9 })))
    await saveUpdateSettings({ autoCheck: true, updateAgents: true })
    setRunningVersion(null)
    assert.isFalse(await checkWhenDue(t.plus({ days: 9 })))
  })

  test('admins see the notice and the page, members see neither', async ({ assert }) => {
    await checkReleases()
    const admin = await signIn(await user('admin'))
    const html = await admin('GET', '/settings/updates', undefined, { Accept: 'text/html' })
    const page = pageFrom(html.body)
    assert.equal(page.component, 'settings/updates')
    assert.equal(page.props.update, '0.3.0')
    assert.deepEqual(
      page.props.releases.map((r: { version: string }) => r.version),
      ['0.3.0', '0.2.1']
    )
    assert.match(page.props.blocked, /not connected/)
    const member = await signIn(await user('member'))
    const overview = await member('GET', '/overview', undefined, { Accept: 'text/html' })
    assert.isNull(pageFrom(overview.body).props.update)
    for (const path of ['/settings/updates', '/settings/updates/status']) {
      const refused = await member('GET', path)
      assert.notEqual(refused.status, 200)
    }
  })

  test('a one-click update survives the restart it causes', async ({ assert, cleanup }) => {
    await checkReleases()
    const { token } = await server('v0.2.0', { panelHost: true })
    const admin = await user('admin')
    const { operation } = await engine.request('panel.update', {}, actorFromUser(admin, 'ui'))

    // The old panel: hands the update to the agent, then is stopped.
    const old = new OperationEngine()
    cleanup(() => old.stop())
    old.start(50)
    const job = await nextJob(token)
    assert.equal(job.kind, 'panel.update')
    assert.deepEqual(job.args, { version: '0.3.0' })
    await status({ STATE: 'running', FROM: '0.2.0', TO: '0.3.0', STARTED: nowIso(), MESSAGE: '' })
    await agentApi(`/jobs/${job.id}`, token, { ok: true, output: { started: true } })
    await new Promise((r) => setTimeout(r, 600))
    await old.stop()
    await operation.refresh()
    assert.equal(operation.status, 'queued')

    // The new panel picks it up and reports the outcome, without a second job.
    setRunningVersion('0.3.0')
    await status({ STATE: 'succeeded', FROM: '0.2.0', TO: '0.3.0', STARTED: nowIso(), MESSAGE: '' })
    await Operation.query().where('id', operation.id).update({ run_after: null })
    const next = new OperationEngine()
    await next.drain()
    await operation.refresh()
    assert.equal(operation.status, 'succeeded')
    assert.deepEqual(JSON.parse(operation.result!), {
      version: '0.3.0',
      from: '0.2.0',
      updated: true,
    })
  })

  test('a rolled back update is reported as failed', async ({ assert }) => {
    await server('v0.2.0', { panelHost: true })
    const { operation } = await engine.request(
      'panel.update',
      { version: '0.3.0' },
      actorFromUser(await user('admin'), 'ui')
    )
    await Operation.query().where('id', operation.id).update({ attempts: 2 })
    await status({
      STATE: 'failed',
      FROM: '0.2.0',
      TO: '0.3.0',
      STARTED: nowIso(),
      MESSAGE: 'RootAdmin 0.3.0 did not start; went back to 0.2.0',
    })
    await engine.drain()
    await operation.refresh()
    assert.equal(operation.status, 'failed')
    assert.match(operation.error!, /went back to 0\.2\.0/)
  })

  test('refuses going back, a busy panel and people without the role', async ({ assert }) => {
    await server('v0.2.0', { panelHost: true })
    const admin = actorFromUser(await user('admin'), 'ui')
    const fails = async (input: Record<string, string>) => {
      const { operation } = await engine.request('panel.update', input, admin)
      await Operation.query().where('id', operation.id).update({ attempts: 2 })
      await engine.drain()
      await operation.refresh()
      assert.equal(operation.status, 'failed')
      return operation.error!
    }
    assert.match(await fails({ version: '0.1.0' }), /--version 0\.1\.0/)
    const { operation: other } = await engine.request('system.health', {}, admin)
    await Operation.query().where('id', other.id).update({ status: 'running' })
    assert.match(await fails({ version: '0.3.0' }), /system\.health/)
    await assert.rejects(() => engine.request('panel.update', { version: '0.3.0; reboot' }, admin))
    const member = actorFromUser(await user('member'), 'ui')
    for (const name of ['panel.update', 'panel.channel.set', 'server.agent.update']) {
      await assert.rejects(() => engine.request(name, {}, member))
    }
  })

  test('a panel on Postgres is told to back up and use the command', async ({ assert }) => {
    env.set('DB_CONNECTION', 'pg')
    await server('v0.2.0', { panelHost: true })
    const { operation } = await engine.request(
      'panel.update',
      { version: '0.3.0' },
      actorFromUser(await user('admin'), 'ui')
    )
    await Operation.query().where('id', operation.id).update({ attempts: 2 })
    await engine.drain()
    await operation.refresh()
    assert.equal(operation.status, 'failed')
    assert.match(operation.error!, /Back up the database/)
  })

  test('the channel is changed on the server itself', async ({ assert }) => {
    const { token } = await server('v0.2.0', { panelHost: true })
    const { operation } = await engine.request(
      'panel.channel.set',
      { channel: 'beta' },
      actorFromUser(await user('admin'), 'ui')
    )
    const done = engine.drain()
    const job = await nextJob(token)
    assert.equal(job.kind, 'panel.channel')
    assert.deepEqual(job.args, { channel: 'beta' })
    await agentApi(`/jobs/${job.id}`, token, { ok: true, output: { channel: 'beta' } })
    await done
    await operation.refresh()
    assert.equal(operation.status, 'succeeded')
  })

  test('agents that are behind are updated, a few at a time and once', async ({ assert }) => {
    const { server: panel } = await server('v0.1.0', { panelHost: true })
    const { server: tooOld } = await server('v0.1.0', {})
    const { server: current } = await server('v0.2.0', { agentUpdate: true })
    const { server: ahead } = await server('v0.3.0', { agentUpdate: true })
    const { server: offline } = await server('v0.1.0', { agentUpdate: true })
    offline.lastSeenAt = DateTime.now().minus({ minutes: 10 })
    await offline.save()
    const behind = []
    for (let i = 0; i < 4; i++) {
      const { server: s } = await server('v0.1.0', { agentUpdate: true })
      behind.push(s)
    }

    await saveUpdateSettings({ autoCheck: true, updateAgents: false })
    assert.equal(await updateAgents(), 0)
    await saveUpdateSettings({ autoCheck: true, updateAgents: true })
    await status({ STATE: 'running', FROM: '0.2.0', TO: '0.3.0', STARTED: nowIso(), MESSAGE: '' })
    assert.equal(await updateAgents(), 0)
    await rm(paths.status)
    assert.equal(await updateAgents(), 3)
    assert.equal(await updateAgents(), 1)
    assert.equal(await updateAgents(), 0)
    const ops = await Operation.query().where('name', 'server.agent.update')
    const ids = ops.map((o) => JSON.parse(o.input).serverId).sort()
    assert.deepEqual(ids, behind.map((s) => s.id).sort())
    for (const s of [panel, tooOld, current, ahead, offline]) assert.notInclude(ids, s.id)
  })

  test('an agent update counts once the agent is back on the new version', async ({ assert }) => {
    const { server: s, token } = await server('v0.1.0', { agentUpdate: true })
    const { operation } = await engine.request(
      'server.agent.update',
      { serverId: s.id },
      actorFromUser(await user('admin'), 'ui')
    )
    const done = engine.drain()
    const job = await nextJob(token)
    assert.equal(job.kind, 'agent.update')
    assert.deepEqual(job.args, { version: '0.2.0' })
    await agentApi(`/jobs/${job.id}`, token, { ok: true, output: { restarting: true } })
    await new Promise((r) => setTimeout(r, 1200))
    await operation.refresh()
    assert.equal(operation.status, 'running')
    await agentApi('/heartbeat', token, {
      facts: { arch: 'amd64', agentVersion: 'v0.2.0', agentUpdate: true },
      metrics: {},
    })
    await done
    await operation.refresh()
    assert.equal(operation.status, 'succeeded')
  })
})
