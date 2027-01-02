import { test } from '@japa/runner'
import { DateTime } from 'luxon'
import testUtils from '@adonisjs/core/services/test_utils'
import env from '#start/env'
import User from '#models/user'
import Server from '#models/server'
import Domain from '#models/domain'
import engine from '#services/operation_engine'
import { actorFromUser } from '#services/actor'
import { normalizeHostname, normalizeUpstream } from '#services/edge'
import '#app/operations/index'

const base = () => `http://${env.get('HOST')}:${env.get('PORT')}`
const agentApi = (path: string, token: string, init: RequestInit = {}) =>
  fetch(`${base()}/agent/v1${path}`, {
    ...init,
    headers: {
      'Accept': 'application/json',
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${token}`,
    },
  })

type AgentJob = { id: string; kind: string; args: Record<string, unknown> }

/** An enrolled, online server (made directly, so the enroll rate limit is not spent). */
async function enrolled() {
  const server = new Server()
  server.merge({
    name: 'edge-1',
    remoteIp: '203.0.113.7',
    enrolledAt: DateTime.now(),
    lastSeenAt: DateTime.now(),
  })
  await server.save()
  const token = server.issueAgentToken()
  await server.save()
  return { serverId: server.id, token }
}

/** Play the agent: take the next job and answer it. */
async function answerNext(token: string, answer: (job: AgentJob) => Record<string, unknown>) {
  let jobs: AgentJob[] = []
  for (let i = 0; i < 20 && !jobs.length; i++) {
    const res = await agentApi('/jobs', token)
    const body = (await res.json()) as { jobs: AgentJob[] }
    if (!body.jobs) throw new Error(`jobs ${res.status} ${JSON.stringify(body)}`)
    jobs = body.jobs
  }
  if (!jobs.length) throw new Error('no job arrived')
  await agentApi(`/jobs/${jobs[0].id}`, token, {
    method: 'POST',
    body: JSON.stringify(answer(jobs[0])),
  })
  return jobs[0]
}

const member = () =>
  User.create({ email: 'dev@example.com', password: 'a-long-passphrase', role: 'member' })

test.group('Domains', (group) => {
  group.each.setup(() => testUtils.db().withGlobalTransaction())

  test('hostnames and upstreams are normalised and public upstreams refused', ({ assert }) => {
    assert.equal(normalizeHostname(' App.Example.COM. '), 'app.example.com')
    assert.isNull(normalizeHostname('localhost'))
    assert.isNull(normalizeHostname('*.example.com'))
    assert.isNull(normalizeHostname('10.0.0.1'))
    assert.equal(normalizeUpstream('127.0.0.1:3000'), '127.0.0.1:3000')
    assert.equal(normalizeUpstream('localhost:8080'), 'localhost:8080')
    assert.equal(normalizeUpstream('192.168.1.10:80'), '192.168.1.10:80')
    for (const bad of [
      '8.8.8.8:80',
      'example.com:80',
      '169.254.169.254:80',
      '127.0.0.1',
      '127.0.0.1:0',
    ]) {
      assert.isNull(normalizeUpstream(bad), bad)
    }
  })

  test('a public upstream is refused before anything is queued', async ({ assert }) => {
    const { serverId } = await enrolled()
    const user = await member()
    await assert.rejects(() =>
      engine.request(
        'domain.attach',
        { serverId, hostname: 'app.example.com', upstream: '1.1.1.1:80' },
        actorFromUser(user, 'ui')
      )
    )
    const domains = await Domain.all()
    assert.lengthOf(domains, 0)
  })

  test('attach sends every route of the server to its agent; detach removes it', async ({
    assert,
  }) => {
    const { serverId, token } = await enrolled()
    const user = await member()
    await Domain.create({
      hostname: 'old.example.com',
      serverId,
      upstream: '127.0.0.1:4000',
      status: 'active',
    })

    const { operation } = await engine.request(
      'domain.attach',
      { serverId, hostname: 'App.Example.com', upstream: '127.0.0.1:3000' },
      actorFromUser(user, 'ui')
    )
    const running = engine.drain()
    const job = await answerNext(token, () => ({ ok: true, output: { routes: 2 } }))
    await running
    assert.equal(job.kind, 'edge.apply')
    assert.deepEqual(job.args.routes, [
      { host: 'app.example.com', upstream: '127.0.0.1:3000' },
      { host: 'old.example.com', upstream: '127.0.0.1:4000' },
    ])
    await operation.refresh()
    assert.equal(operation.status, 'succeeded', operation.error ?? '')
    const domain = await Domain.findByOrFail('hostname', 'app.example.com')
    assert.equal(domain.status, 'active')
    assert.isNotNull(domain.appliedAt)

    const detach = await engine.request(
      'domain.detach',
      { hostname: 'app.example.com' },
      actorFromUser(user, 'ui')
    )
    // High risk: a member's request waits for an admin unless policy says otherwise.
    if (detach.operation.status === 'awaiting_approval') {
      const admin = await User.create({
        email: 'admin@example.com',
        password: 'a-long-passphrase',
        role: 'admin',
      })
      await engine.decide(detach.operation.id, actorFromUser(admin, 'ui'), true)
    }
    const running2 = engine.drain()
    const job2 = await answerNext(token, () => ({ ok: true, output: { routes: 1 } }))
    await running2
    assert.deepEqual(job2.args.routes, [{ host: 'old.example.com', upstream: '127.0.0.1:4000' }])
    assert.isNull(await Domain.findBy('hostname', 'app.example.com'))
  })

  test('a failed apply marks the domain as errored, and a domain stays on one server', async ({
    assert,
  }) => {
    const a = await enrolled()
    const b = await enrolled()
    const user = await member()
    const { operation } = await engine.request(
      'domain.attach',
      { serverId: a.serverId, hostname: 'app.example.com', upstream: '127.0.0.1:3000' },
      actorFromUser(user, 'ui')
    )
    const running = engine.drain()
    await answerNext(a.token, () => ({ ok: false, error: 'caddy admin API unreachable' }))
    await running
    await operation.refresh()
    // Idempotent, so it is queued for one retry with backoff.
    assert.equal(operation.status, 'queued')
    assert.include(operation.error!, 'unreachable')
    const domain = await Domain.findByOrFail('hostname', 'app.example.com')
    assert.equal(domain.status, 'error')
    assert.include(domain.lastError!, 'unreachable')

    const other = await engine.request(
      'domain.attach',
      { serverId: b.serverId, hostname: 'app.example.com', upstream: '127.0.0.1:3000' },
      actorFromUser(user, 'ui')
    )
    await engine.drain()
    await other.operation.refresh()
    assert.include(other.operation.error!, 'another server')
  })
})
