import { test } from '@japa/runner'
import { DateTime } from 'luxon'
import testUtils from '@adonisjs/core/services/test_utils'
import env from '#start/env'
import User from '#models/user'
import Server from '#models/server'
import Project from '#models/project'
import Build from '#models/build'
import Deployment from '#models/deployment'
import engine from '#services/operation_engine'
import { actorFromUser } from '#services/actor'
import Domain from '#models/domain'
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

type AgentJob = { id: string; kind: string; args: Record<string, string> }

async function enrolled() {
  const server = new Server()
  server.merge({ name: 'build-1', enrolledAt: DateTime.now(), lastSeenAt: DateTime.now() })
  await server.save()
  const token = server.issueAgentToken()
  await server.save()
  return { serverId: server.id, token }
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

const member = () =>
  User.create({ email: 'dev@example.com', password: 'a-long-passphrase', role: 'member' })

async function createProject(serverId: string, extra: Record<string, string> = {}) {
  const user = await member()
  const { operation } = await engine.request(
    'project.create',
    {
      name: 'Marketing Site',
      repoUrl: 'https://github.com/acme/site.git',
      branch: 'main',
      serverId,
      ...extra,
    },
    actorFromUser(user, 'ui')
  )
  await engine.drain()
  await operation.refresh()
  if (operation.status !== 'succeeded') throw new Error(operation.error ?? operation.status)
  const { projectId } = JSON.parse(operation.result!) as { projectId: string }
  return { project: await Project.findOrFail(projectId), user }
}

/** Answers the next n jobs with success and returns them in order. */
async function answer(token: string, n: number, fail?: (j: AgentJob) => string | null) {
  const seen: AgentJob[] = []
  for (let i = 0; i < n; i++) {
    const j = await nextJob(token)
    seen.push(j)
    const error = fail?.(j) ?? null
    await agentApi(`/jobs/${j.id}`, token, {
      method: 'POST',
      body: JSON.stringify(error ? { ok: false, error } : { ok: true, output: {} }),
    })
  }
  return seen
}

const args = (j: AgentJob) => j.args as unknown as Record<string, any>

test.group('Scaling (M16)', (group) => {
  group.each.setup(() => testUtils.db().withGlobalTransaction())

  test('production runs several health-checked copies behind one balanced route', async ({
    assert,
  }) => {
    const { serverId, token } = await enrolled()
    const { project, user } = await createProject(serverId, {})
    const actor = actorFromUser(user, 'ui')
    await engine.request(
      'project.configure',
      { projectId: project.id, productionDomain: 'app.example.com', healthPath: '/up' },
      actor
    )
    const pre = await engine.request('project.scale', { projectId: project.id, replicas: 3 }, actor)
    await engine.drain()
    await pre.operation.refresh()
    assert.equal(pre.operation.status, 'succeeded', pre.operation.error ?? '')
    assert.isFalse(JSON.parse(pre.operation.result!).live)

    const build = await Build.create({
      projectId: project.id,
      number: 1,
      status: 'succeeded',
      trigger: 'manual',
      branch: 'main',
      framework: 'node',
      image: 'rootadmin/marketing-site:1',
    })
    const { operation } = await engine.request(
      'project.deploy',
      { projectId: project.id, buildId: build.id, environment: 'production' },
      actor
    )
    const running = engine.drain()
    const jobs = await answer(token, 4)
    await running
    await operation.refresh()
    assert.equal(operation.status, 'succeeded', operation.error ?? '')
    const runs = jobs.slice(0, 3).map(args)
    assert.deepEqual(
      runs.map((a) => a.name),
      ['ra-marketing-site-prod-1', 'ra-marketing-site-prod-1-r2', 'ra-marketing-site-prod-1-r3']
    )
    assert.lengthOf(new Set(runs.map((a) => a.port)), 3)
    assert.isTrue(runs.every((a) => a.healthPath === '/up'))
    const edge = args(jobs[3])
    assert.equal(jobs[3].kind, 'edge.apply')
    const route = edge.routes[0]
    assert.deepEqual(
      route.upstreams,
      runs.map((a) => `127.0.0.1:${a.port}`)
    )
    assert.equal(route.upstream, route.upstreams[0])
    assert.equal(route.health_path, '/up')

    // Down to one: traffic moves first, then the extra copies stop.
    const down = await engine.request(
      'project.scale',
      { projectId: project.id, replicas: 1 },
      actor
    )
    const running2 = engine.drain()
    const downJobs = await answer(token, 3)
    await running2
    await down.operation.refresh()
    assert.equal(down.operation.status, 'succeeded', down.operation.error ?? '')
    assert.deepEqual(
      downJobs.map((j) => j.kind),
      ['edge.apply', 'container.remove', 'container.remove']
    )
    assert.notProperty(args(downJobs[0]).routes[0], 'upstreams')
    const domain = await Domain.findByOrFail('hostname', 'app.example.com')
    assert.equal(domain.upstream, `127.0.0.1:${runs[0].port}`)

    // Up to two: the new copy starts and is healthy before it gets traffic.
    const up = await engine.request('project.scale', { projectId: project.id, replicas: 2 }, actor)
    const running3 = engine.drain()
    const upJobs = await answer(token, 2)
    await running3
    await up.operation.refresh()
    assert.equal(up.operation.status, 'succeeded', up.operation.error ?? '')
    assert.deepEqual(
      upJobs.map((j) => j.kind),
      ['container.run', 'edge.apply']
    )
    assert.equal(args(upJobs[0]).name, 'ra-marketing-site-prod-1-r2')
    assert.lengthOf(args(upJobs[1]).routes[0].upstreams, 2)
    const live = await Deployment.findByOrFail('project_id', project.id)
    assert.lengthOf(JSON.parse(live.replicas!), 1)
    await project.refresh()
    assert.equal(project.replicas, 2)
  })

  test('if one copy fails, the copies already started are removed and nothing goes live', async ({
    assert,
  }) => {
    const { serverId, token } = await enrolled()
    const { project, user } = await createProject(serverId, {})
    const actor = actorFromUser(user, 'ui')
    await engine.request('project.scale', { projectId: project.id, replicas: 2 }, actor)
    await engine.drain()
    const build = await Build.create({
      projectId: project.id,
      number: 1,
      status: 'succeeded',
      trigger: 'manual',
      branch: 'main',
      framework: 'node',
      image: 'rootadmin/marketing-site:1',
    })
    const { operation } = await engine.request(
      'project.deploy',
      { projectId: project.id, buildId: build.id, environment: 'production' },
      actor
    )
    const running = engine.drain()
    const jobs = await answer(token, 3, (j) =>
      j.kind === 'container.run' && args(j).name.endsWith('-r2') ? 'health check failed' : null
    )
    await running
    await operation.refresh()
    assert.equal(operation.status, 'failed')
    assert.include(operation.error!, '-r2')
    assert.equal(jobs[2].kind, 'container.remove')
    assert.equal(args(jobs[2]).name, 'ra-marketing-site-prod-1')
    const d = await Deployment.findByOrFail('project_id', project.id)
    assert.equal(d.status, 'failed')
  })

  test('scaling is bounded', async ({ assert }) => {
    const { serverId } = await enrolled()
    const { project, user } = await createProject(serverId, {})
    const res = await engine
      .request('project.scale', { projectId: project.id, replicas: 11 }, actorFromUser(user, 'ui'))
      .catch((error: Error) => error)
    assert.instanceOf(res, Error)
  })
})
