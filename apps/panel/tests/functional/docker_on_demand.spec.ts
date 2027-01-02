import { test } from '@japa/runner'
import { DateTime } from 'luxon'
import testUtils from '@adonisjs/core/services/test_utils'
import env from '#start/env'
import User from '#models/user'
import Server from '#models/server'
import engine from '#services/operation_engine'
import { actorFromUser } from '#services/actor'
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

async function enrolled() {
  const server = new Server()
  server.merge({ name: 'light-1', enrolledAt: DateTime.now(), lastSeenAt: DateTime.now() })
  await server.save()
  const token = server.issueAgentToken()
  await server.save()
  return { server, token }
}

let n = 0
const user = (role: string) =>
  User.create({
    email: `dock${++n}@example.com`,
    password: 'a-long-passphrase-xxxxxxxxxxxxxxxxxxxxxxx',
    role,
    kind: 'human',
  })

test.group('Docker on demand (M19)', (group) => {
  group.each.setup(() => testUtils.db().withGlobalTransaction())

  test('the agent reports whether Docker is on and can be installed', async ({ assert }) => {
    const { server, token } = await enrolled()
    const hb = await agentApi('/heartbeat', token, {
      method: 'POST',
      body: JSON.stringify({
        facts: { arch: 'amd64', agentVersion: '0.1.0', docker: false, dockerInstall: true },
        metrics: {},
      }),
    })
    assert.equal(hb.status, 200)
    await server.refresh()
    const facts = JSON.parse(server.facts!)
    assert.isFalse(facts.docker)
    assert.isTrue(facts.dockerInstall)
  })

  test('installing Docker is an admin job sent to the agent', async ({ assert }) => {
    const { server, token } = await enrolled()
    const member = await user('member')
    await assert.rejects(() =>
      engine.request('server.docker.install', { serverId: server.id }, actorFromUser(member, 'ui'))
    )

    const admin = await user('admin')
    const { operation } = await engine.request(
      'server.docker.install',
      { serverId: server.id },
      actorFromUser(admin, 'ui')
    )
    const done = engine.drain()
    let job: AgentJob | undefined
    for (let i = 0; i < 20 && !job; i++) {
      const res = await agentApi('/jobs', token)
      const body = (await res.json()) as { jobs?: AgentJob[] }
      job = body.jobs?.[0]
    }
    assert.equal(job?.kind, 'docker.install')
    assert.deepEqual(job?.args, {})
    await agentApi(`/jobs/${job!.id}`, token, {
      method: 'POST',
      body: JSON.stringify({ ok: true, output: { installed: true, restarting: true } }),
    })
    await done
    await operation.refresh()
    assert.equal(operation.status, 'succeeded')
  })
})
