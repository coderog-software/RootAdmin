import { test } from '@japa/runner'
import { DateTime } from 'luxon'
import testUtils from '@adonisjs/core/services/test_utils'
import db from '@adonisjs/lucid/services/db'
import env from '#start/env'
import User from '#models/user'
import Server from '#models/server'
import Project from '#models/project'
import Build from '#models/build'
import Deployment from '#models/deployment'
import Process from '#models/process'
import engine from '#services/operation_engine'
import { actorFromUser } from '#services/actor'
import { idleDeployments } from '#services/sleep'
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

type AgentJob = { id: string; kind: string; args: Record<string, any> }

async function enrolled(facts: Record<string, unknown>) {
  const server = new Server()
  server.merge({
    name: 'web-1',
    enrolledAt: DateTime.now(),
    lastSeenAt: DateTime.now(),
    facts: JSON.stringify(facts),
  })
  await server.save()
  const token = server.issueAgentToken()
  await server.save()
  return { server, token }
}

async function nextJob(token: string) {
  for (let i = 0; i < 20; i++) {
    const res = await agentApi('/jobs', token)
    const body = (await res.json()) as { jobs?: AgentJob[] }
    if (!body.jobs) throw new Error(`jobs ${res.status}`)
    if (body.jobs.length) return body.jobs[0]
  }
  throw new Error('no job arrived')
}

async function answer(token: string, kinds: string[]) {
  const seen: AgentJob[] = []
  for (const kind of kinds) {
    const j = await nextJob(token)
    if (j.kind !== kind) throw new Error(`expected ${kind}, got ${j.kind}`)
    seen.push(j)
    await agentApi(`/jobs/${j.id}`, token, {
      method: 'POST',
      body: JSON.stringify({ ok: true, output: {} }),
    })
  }
  return seen
}

/** A project with a live production deployment of two copies at shop.example.com. */
async function liveProject(facts = { accessLog: true, wake: true }) {
  const { server, token } = await enrolled(facts)
  const user = await User.create({
    email: 'dev@example.com',
    password: 'a-long-passphrase',
    role: 'member',
  })
  const project = await Project.create({
    name: 'Shop',
    slug: 'shop',
    repoUrl: 'https://github.com/acme/shop.git',
    branch: 'main',
    serverId: server.id,
    productionDomain: 'shop.example.com',
    replicas: 2,
    webhookSecret: 'x'.repeat(32),
  })
  const build = await Build.create({
    projectId: project.id,
    number: 1,
    status: 'succeeded',
    trigger: 'manual',
    branch: 'main',
    framework: 'node',
    image: 'rootadmin/shop:1',
  })
  const actor = actorFromUser(user, 'ui')
  const { operation } = await engine.request(
    'project.deploy',
    { projectId: project.id, buildId: build.id, environment: 'production' },
    actor
  )
  const running = engine.drain()
  await answer(token, ['container.run', 'container.run', 'edge.apply'])
  await running
  await operation.refresh()
  if (operation.status !== 'succeeded') throw new Error(operation.error ?? operation.status)
  return { server, token, project, actor, user }
}

async function run(
  name: string,
  input: Record<string, unknown>,
  actor: any,
  token: string,
  kinds: string[]
) {
  const { operation } = await engine.request(name, input, actor)
  const draining = engine.drain()
  const jobs = await answer(token, kinds)
  await draining
  await operation.refresh()
  return { operation, jobs }
}

test.group('Scale to zero (M16)', (group) => {
  group.each.setup(() => testUtils.db().withGlobalTransaction())

  test('sleep needs a wake page and request counts on the server, and no workers', async ({
    assert,
  }) => {
    const old = await liveProject({ accessLog: true, wake: false })
    const res = await run(
      'project.sleep.set',
      { projectId: old.project.id, minutes: 15 },
      old.actor,
      old.token,
      []
    )
    assert.equal(res.operation.status, 'failed')
    assert.include(res.operation.error!, 'wake page')

    await old.server.merge({ facts: JSON.stringify({ accessLog: true, wake: true }) }).save()
    await Process.create({ projectId: old.project.id, name: 'queue', command: 'node queue.js' })
    const workers = await run(
      'project.sleep.set',
      { projectId: old.project.id, minutes: 15 },
      old.actor,
      old.token,
      []
    )
    assert.equal(workers.operation.status, 'failed')
    assert.include(workers.operation.error!, 'workers')

    await Process.query().where('project_id', old.project.id).delete()
    const tooSoon = await run(
      'project.sleep.set',
      { projectId: old.project.id, minutes: 2 },
      old.actor,
      old.token,
      []
    )
    assert.equal(tooSoon.operation.status, 'failed')
    const ok = await run(
      'project.sleep.set',
      { projectId: old.project.id, minutes: 15 },
      old.actor,
      old.token,
      []
    )
    assert.equal(ok.operation.status, 'succeeded', ok.operation.error ?? '')
  })

  test('sleeping moves traffic to the wake page first, then stops every copy; a request wakes it once', async ({
    assert,
  }) => {
    const { token, project, actor } = await liveProject()
    const slept = await run('project.sleep', { projectId: project.id }, actor, token, [
      'edge.apply',
      'container.remove',
      'container.remove',
    ])
    assert.equal(slept.operation.status, 'succeeded', slept.operation.error ?? '')
    assert.isTrue(slept.jobs[0].args.routes[0].sleeping)
    const d = await Deployment.findByOrFail('project_id', project.id)
    assert.isNotNull(d.sleepingAt)
    assert.equal(d.status, 'active')

    // Scaling while asleep only changes the count used on waking.
    const scaled = await run(
      'project.scale',
      { projectId: project.id, replicas: 3 },
      actor,
      token,
      []
    )
    assert.equal(scaled.operation.status, 'succeeded', scaled.operation.error ?? '')

    // The agent reports a request on the sleeping hostname: one wake, however many requests.
    const first = await agentApi('/wake', token, {
      method: 'POST',
      body: JSON.stringify({ host: 'Shop.Example.com' }),
    })
    assert.deepEqual(await first.json(), { wake: true, queued: true })
    const again = await agentApi('/wake', token, {
      method: 'POST',
      body: JSON.stringify({ host: 'shop.example.com' }),
    })
    assert.deepEqual(await again.json(), { wake: true, queued: false })
    const unknown = await agentApi('/wake', token, {
      method: 'POST',
      body: JSON.stringify({ host: 'other.example.com' }),
    })
    assert.deepEqual(await unknown.json(), { wake: false })

    const draining = engine.drain()
    const jobs = await answer(token, ['container.run', 'container.run', 'edge.apply'])
    await draining
    assert.deepEqual(
      jobs.slice(0, 2).map((j) => j.args.name),
      ['ra-shop-prod-1', 'ra-shop-prod-1-r2']
    )
    assert.notProperty(jobs[2].args.routes[0], 'sleeping')
    assert.lengthOf(jobs[2].args.routes[0].upstreams, 2)
    await d.refresh()
    assert.isNull(d.sleepingAt)
    assert.isNotNull(d.wokenAt)
  })

  test('only deployments with no recent requests are idle', async ({ assert }) => {
    const { server, project } = await liveProject()
    project.sleepAfterMinutes = 15
    await project.save()
    const d = await Deployment.findByOrFail('project_id', project.id)
    const now = DateTime.now().plus({ minutes: 30 })
    const row = (at: DateTime) => ({
      server_id: server.id,
      project_id: project.id,
      host: 'shop.example.com',
      at: at.toUTC().toSQL({ includeOffset: false }),
      requests: 3,
    })
    // A request 5 minutes before "now": not idle.
    await db.table('request_stats').insert(row(now.minus({ minutes: 5 }).startOf('minute')))
    assert.lengthOf(await idleDeployments(now), 0)
    // 40 minutes later there is nothing new: idle.
    const later = now.plus({ minutes: 40 })
    const idle = await idleDeployments(later)
    assert.deepEqual(
      idle.map((x) => x.id),
      [d.id]
    )
    // Sleep off: never idle.
    project.sleepAfterMinutes = null
    await project.save()
    assert.lengthOf(await idleDeployments(later), 0)
  })
})
