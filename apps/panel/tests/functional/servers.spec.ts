import { test } from '@japa/runner'
import { DateTime } from 'luxon'
import testUtils from '@adonisjs/core/services/test_utils'
import env from '#start/env'
import User from '#models/user'
import Server from '#models/server'
import ServerJob from '#models/server_job'
import engine from '#services/operation_engine'
import { actorFromUser } from '#services/actor'
import '#app/operations/index'

const base = () => `http://${env.get('HOST')}:${env.get('PORT')}`
const agentApi = (path: string, token: string | null, init: RequestInit = {}) =>
  fetch(`${base()}/agent/v1${path}`, {
    ...init,
    headers: {
      'Accept': 'application/json',
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
  })

async function newServer() {
  const server = new Server()
  server.name = 'web-1'
  const code = server.issueEnrollCode()
  await server.save()
  return { server, code }
}

async function enrolled() {
  const { code } = await newServer()
  const res = await agentApi('/enroll', null, {
    method: 'POST',
    body: JSON.stringify({ code, facts: { hostname: 'web-1.local', os: 'Ubuntu 24.04' } }),
  })
  const body = (await res.json()) as { serverId: string; token: string }
  return { ...body, status: res.status }
}

test.group('Server agents', (group) => {
  group.each.setup(() => testUtils.db().withGlobalTransaction())

  test('an enrollment code works once and yields a credential', async ({ assert }) => {
    const { server, code } = await newServer()
    const first = await agentApi('/enroll', null, {
      method: 'POST',
      body: JSON.stringify({ code, facts: { hostname: 'web-1.local' } }),
    })
    assert.equal(first.status, 200)
    const { token, serverId } = (await first.json()) as { token: string; serverId: string }
    assert.equal(serverId, server.id)
    assert.match(token, /^ras_/)

    const again = await agentApi('/enroll', null, {
      method: 'POST',
      body: JSON.stringify({ code }),
    })
    assert.equal(again.status, 401)

    await server.refresh()
    assert.equal(server.status, 'online')
    assert.equal(server.hostname, 'web-1.local')
    assert.notInclude(server.tokenHash!, token.split('.')[1])
  })

  test('expired codes and bad credentials are refused', async ({ assert }) => {
    const { server, code } = await newServer()
    server.enrollExpiresAt = DateTime.now().minus({ minutes: 1 })
    await server.save()
    const expired = await agentApi('/enroll', null, {
      method: 'POST',
      body: JSON.stringify({ code }),
    })
    assert.equal(expired.status, 401)
    const bogus = await agentApi('/heartbeat', `ras_${server.id}.nope`, {
      method: 'POST',
      body: '{}',
    })
    assert.equal(bogus.status, 401)
  })

  test('heartbeats store metrics; disconnecting revokes the credential', async ({ assert }) => {
    const { token, serverId } = await enrolled()
    const hb = await agentApi('/heartbeat', token, {
      method: 'POST',
      body: JSON.stringify({ metrics: { load: [0.5, 0.4, 0.3], memTotalMb: 2000 } }),
    })
    assert.equal(hb.status, 200)
    const server = await Server.findOrFail(serverId)
    assert.deepEqual(JSON.parse(server.metrics!).load, [0.5, 0.4, 0.3])

    server.merge({ tokenHash: null, disabledAt: DateTime.now() })
    await server.save()
    const after = await agentApi('/heartbeat', token, { method: 'POST', body: '{}' })
    assert.equal(after.status, 401)
  })

  test('a server operation runs as a job on the agent', async ({ assert }) => {
    const { token, serverId } = await enrolled()
    const ann = await User.create({
      email: 'ops@example.com',
      password: 'a-long-passphrase',
      role: 'member',
    })
    const { operation } = await engine.request(
      'server.service.status',
      { serverId, service: 'nginx' },
      actorFromUser(ann, 'ui')
    )
    const running = engine.drain()

    // Play the agent: pick up the job and answer it.
    let jobs: { id: string; kind: string; args: { service: string } }[] = []
    for (let i = 0; i < 20 && !jobs.length; i++) {
      const res = await agentApi('/jobs', token)
      jobs = ((await res.json()) as { jobs: typeof jobs }).jobs
    }
    assert.lengthOf(jobs, 1)
    assert.equal(jobs[0].kind, 'service.status')
    assert.equal(jobs[0].args.service, 'nginx')
    const answer = await agentApi(`/jobs/${jobs[0].id}`, token, {
      method: 'POST',
      body: JSON.stringify({
        ok: true,
        output: { service: 'nginx', state: 'active', active: true },
      }),
    })
    assert.equal(answer.status, 200)

    await running
    await operation.refresh()
    assert.equal(operation.status, 'succeeded')
    assert.equal(JSON.parse(operation.result!).state, 'active')
    const job = await ServerJob.findOrFail(jobs[0].id)
    assert.equal(job.operationId, operation.id)
  })

  test('another server cannot answer a job, and bad service names never reach the agent', async ({
    assert,
  }) => {
    const a = await enrolled()
    const b = await enrolled()
    const server = await Server.findOrFail(a.serverId)
    const job = await ServerJob.create({
      serverId: server.id,
      kind: 'ping',
      args: '{}',
      status: 'sent',
      expiresAt: DateTime.now().plus({ minutes: 1 }),
    })
    const res = await agentApi(`/jobs/${job.id}`, b.token, {
      method: 'POST',
      body: JSON.stringify({ ok: true }),
    })
    assert.equal(res.status, 404)

    const ann = await User.create({
      email: 'x@example.com',
      password: 'a-long-passphrase',
      role: 'member',
    })
    await assert.rejects(() =>
      engine.request(
        'server.service.restart',
        { serverId: a.serverId, service: '--force; reboot' },
        actorFromUser(ann, 'ui')
      )
    )
  })
})
