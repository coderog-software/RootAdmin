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
import '#app/operations/index'

/** M19: a project's own Docker Compose file runs as one stack, one copy. */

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

async function nextJob(token: string) {
  for (let i = 0; i < 40; i++) {
    const res = await agentApi('/jobs', token)
    const body = (await res.json()) as { jobs?: AgentJob[] }
    if (body.jobs?.length) return body.jobs[0]
  }
  throw new Error('no job arrived')
}
const reply = (token: string, id: string, output: unknown, ok = true) =>
  agentApi(`/jobs/${id}`, token, {
    method: 'POST',
    body: JSON.stringify(ok ? { ok: true, output } : { ok: false, error: 'it broke' }),
  })

/** Answer whatever else the agent is asked until the operations finish. */
async function finish(token: string, done: Promise<unknown>) {
  let finished = false
  void done.then(() => (finished = true))
  const seen: AgentJob[] = []
  while (!finished) {
    const res = await agentApi('/jobs', token)
    const body = (await res.json()) as { jobs?: AgentJob[] }
    for (const j of body.jobs ?? []) {
      seen.push(j)
      await reply(token, j.id, { removed: true, healthy: true })
    }
  }
  await done
  return seen
}

async function world() {
  const server = new Server()
  server.merge({ name: 'web-1', enrolledAt: DateTime.now(), lastSeenAt: DateTime.now() })
  await server.save()
  const token = server.issueAgentToken()
  await server.save()
  const member = await User.create({
    email: 'dev@compose.example',
    password: 'a-long-passphrase',
    role: 'member',
  })
  const actor = actorFromUser(member, 'ui')
  const { operation } = await engine.request(
    'project.create',
    {
      name: 'Shop',
      repoUrl: 'https://github.com/acme/shop.git',
      branch: 'main',
      serverId: server.id,
    },
    actor
  )
  await engine.drain()
  await operation.refresh()
  const project = await Project.findOrFail(JSON.parse(operation.result!).projectId)
  // Builds here are answered by hand; no deploy follows them.
  project.autoDeploy = false
  await project.save()
  return { server, token, member, actor, project }
}

async function run(name: string, input: Record<string, unknown>, actor: any) {
  const { operation } = await engine.request(name, input, actor)
  await engine.drain()
  await operation.refresh()
  return operation
}

test.group('Docker Compose projects (M19)', (group) => {
  group.each.setup(() => testUtils.db().withGlobalTransaction())

  test('a compose project builds with the compose engine and its settings', async ({ assert }) => {
    const { token, actor, project } = await world()
    const configured = await run(
      'project.configure',
      {
        projectId: project.id,
        runtime: 'compose',
        composeFile: 'deploy/compose.prod.yaml',
        composeService: 'App',
      },
      actor
    )
    assert.equal(configured.status, 'succeeded', configured.error ?? '')
    await project.refresh()
    assert.equal(project.runtime, 'compose')
    assert.equal(project.composeFile, 'deploy/compose.prod.yaml')
    assert.equal(project.composeService, 'app')

    const { operation } = await engine.request('project.build', { projectId: project.id }, actor)
    const done = engine.drain()
    const job = await nextJob(token)
    assert.equal(job.kind, 'build.run')
    assert.equal(job.args.engine, 'compose')
    assert.equal(job.args.composeFile, 'deploy/compose.prod.yaml')
    assert.equal(job.args.composeService, 'app')
    await reply(token, job.id, {
      commit: 'a'.repeat(40),
      message: 'stack',
      framework: 'compose',
      image: job.args.image,
    })
    await done
    await operation.refresh()
    assert.equal(operation.status, 'succeeded', operation.error ?? '')
    const build = await Build.query().where('project_id', project.id).firstOrFail()
    assert.equal(build.framework, 'compose')
  })

  test('bad compose settings are refused', async ({ assert }) => {
    const { actor, project } = await world()
    for (const input of [
      { composeFile: '../../etc/compose.yaml' },
      { composeFile: '/etc/compose.yaml' },
      { composeService: 'web;rm' },
    ]) {
      await assert.rejects(
        () => engine.request('project.configure', { projectId: project.id, ...input }, actor),
        /Validation failure/
      )
    }
    project.replicas = 3
    await project.save()
    const scaled = await run(
      'project.configure',
      { projectId: project.id, runtime: 'compose' },
      actor
    )
    assert.match(scaled.error ?? '', /one copy/)
    project.replicas = 1
    project.previewDomain = 'preview.example.com'
    await project.save()
    const previews = await run(
      'project.configure',
      { projectId: project.id, runtime: 'compose' },
      actor
    )
    assert.match(previews.error ?? '', /no previews/)
  })

  test('a stack runs one copy in production, stopping the old one first', async ({ assert }) => {
    const { token, actor, project } = await world()
    await run('project.configure', { projectId: project.id, runtime: 'compose' }, actor)
    const build = await Build.create({
      projectId: project.id,
      number: 1,
      status: 'succeeded',
      trigger: 'manual',
      branch: 'main',
      framework: 'compose',
      image: `rootadmin/${project.slug}:1`,
      startedAt: DateTime.now(),
      finishedAt: DateTime.now(),
    })
    const deploy = async () => {
      const { operation } = await engine.request(
        'project.deploy',
        { projectId: project.id, buildId: build.id, environment: 'production' },
        actor
      )
      return { operation, done: engine.drain() }
    }
    const first = await deploy()
    const start = await nextJob(token)
    assert.equal(start.kind, 'container.run')
    assert.equal(start.args.image, `rootadmin/${project.slug}:1`)
    await reply(token, start.id, { healthy: true })
    await finish(token, first.done)

    const second = await deploy()
    const stop = await nextJob(token)
    assert.equal(stop.kind, 'container.remove')
    assert.equal(stop.args.name, start.args.name)
    await reply(token, stop.id, { removed: true })
    const fresh = await nextJob(token)
    assert.equal(fresh.kind, 'container.run')
    await reply(token, fresh.id, { healthy: true })
    const rest = await finish(token, second.done)
    assert.notInclude(
      rest.map((j) => j.kind),
      'container.run',
      'one copy only'
    )
    await second.operation.refresh()
    assert.equal(second.operation.status, 'succeeded', second.operation.error ?? '')
    const live = await Deployment.query().where('project_id', project.id).where('status', 'active')
    assert.lengthOf(live, 1)
  }).timeout(120_000)

  test('compose stacks have no copies, previews, workers, cron jobs or extra servers', async ({
    assert,
  }) => {
    const { actor, project } = await world()
    await run('project.configure', { projectId: project.id, runtime: 'compose' }, actor)
    const build = await Build.create({
      projectId: project.id,
      number: 1,
      status: 'succeeded',
      trigger: 'manual',
      branch: 'main',
      framework: 'compose',
      image: `rootadmin/${project.slug}:1`,
    })
    const attempts: [string, Record<string, unknown>, RegExp][] = [
      [
        'project.scale',
        { projectId: project.id, replicas: 2 },
        /Docker Compose stack, which runs one copy/,
      ],
      [
        'project.deploy',
        { projectId: project.id, buildId: build.id, environment: 'preview' },
        /production only/,
      ],
      [
        'project.configure',
        { projectId: project.id, previewDomain: 'pv.example.com' },
        /no previews/,
      ],
      [
        'project.process.set',
        { projectId: project.id, name: 'queue', command: 'run queue' },
        /services in its compose file/,
      ],
      [
        'project.cron.set',
        { projectId: project.id, name: 'nightly', schedule: '@daily', command: 'run it' },
        /no cron jobs/,
      ],
    ]
    for (const [name, input, why] of attempts) {
      const op = await run(name, input, actor)
      assert.include(['failed', 'queued'], op.status, name)
      assert.match(op.error ?? '', why, name)
    }
  })

  test('deleting a project stops it and, when asked, deletes its volumes', async ({ assert }) => {
    const { token, actor, project, server } = await world()
    const build = await Build.create({
      projectId: project.id,
      number: 1,
      status: 'succeeded',
      trigger: 'manual',
      branch: 'main',
      image: `rootadmin/${project.slug}:1`,
    })
    await Deployment.create({
      projectId: project.id,
      buildId: build.id,
      serverId: server.id,
      number: 1,
      environment: 'production',
      branch: 'main',
      status: 'active',
      container: 'ra-shop-prod-1',
      port: 20000,
    })
    const { operation } = await engine.request(
      'project.delete',
      { projectId: project.id, deleteData: true },
      actor
    )
    const seen = await finish(token, engine.drain())
    await operation.refresh()
    assert.equal(operation.status, 'succeeded', operation.error ?? '')
    assert.deepEqual(
      seen.map((j) => [j.kind, j.args.name ?? j.args.project]),
      [
        ['container.remove', 'ra-shop-prod-1'],
        ['project.volumes.remove', project.slug],
      ]
    )
    assert.isNull(await Project.find(project.id))
  }).timeout(120_000)
})
