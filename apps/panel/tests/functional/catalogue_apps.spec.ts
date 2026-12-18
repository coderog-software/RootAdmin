import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from '@japa/runner'
import { DateTime } from 'luxon'
import testUtils from '@adonisjs/core/services/test_utils'
import env from '#start/env'
import User from '#models/user'
import Server from '#models/server'
import Project from '#models/project'
import Build from '#models/build'
import Deployment from '#models/deployment'
import Operation from '#models/operation'
import engine from '#services/operation_engine'
import { actorFromUser } from '#services/actor'
import { fillLinks, urlFor } from '#services/deploys'
import { RUNTIME_APPS, TEMPLATES } from '#app/catalogue/templates'
import '#app/operations/index'

/** M18 part 2: catalogue apps run an allow-listed image with a data volume. */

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
const reply = (token: string, id: string, ok: boolean) =>
  agentApi(`/jobs/${id}`, token, {
    method: 'POST',
    body: JSON.stringify(
      ok ? { ok: true, output: { ready: true, healthy: true } } : { ok: false, error: 'it broke' }
    ),
  })

async function world() {
  const server = new Server()
  server.merge({ name: 'web-1', enrolledAt: DateTime.now(), lastSeenAt: DateTime.now() })
  await server.save()
  const token = server.issueAgentToken()
  await server.save()
  const member = await User.create({
    email: 'dev@apps.example',
    password: 'a-long-passphrase',
    role: 'member',
  })
  return { server, token, member }
}

/** Deploy WordPress and answer the agent: the add-on, then the app container. */
async function deployWordPress() {
  const w = await world()
  const { operation } = await engine.request(
    'template.deploy',
    { templateId: 'wordpress', name: 'Blog', serverId: w.server.id },
    actorFromUser(w.member, 'ui')
  )
  const done = engine.drain()
  const addonJob = await nextJob(w.token)
  assert(addonJob.kind === 'addon.run' && addonJob.args.kind === 'mariadb')
  await reply(w.token, addonJob.id, true)
  const run = await nextJob(w.token)
  await reply(w.token, run.id, true)
  await done
  await operation.refresh()
  const result = JSON.parse(operation.result ?? '{}')
  const project = await Project.findOrFail(result.projectId)
  return { ...w, operation, result, project, run }
}

function assert(ok: boolean): asserts ok {
  if (!ok) throw new Error('unexpected agent job')
}

test.group('Catalogue apps (M18)', (group) => {
  group.each.setup(() => testUtils.db().withGlobalTransaction())

  test("the panel's apps match the agent's allow-list", ({ assert: a }) => {
    const go = readFileSync(
      join(import.meta.dirname, '..', '..', '..', '..', 'agent/internal/container/apps.go'),
      'utf8'
    )
    const agent = new Map(
      [...go.matchAll(/"([a-z0-9-]+)":\s*\{Image: "([^"]+)", Paths: \[\]string\{"([^"]+)"\}/g)].map(
        (m) => [m[1], { image: m[2], path: m[3] }]
      )
    )
    const apps = TEMPLATES.filter((t) => t.app)
    a.isAbove(apps.length, 3)
    a.equal(agent.size, apps.length + Object.keys(RUNTIME_APPS).length)
    for (const r of Object.values(RUNTIME_APPS)) {
      a.deepEqual(agent.get(r.id), { image: r.image, path: r.volumePath }, r.id)
    }
    for (const t of apps) {
      a.deepEqual(agent.get(t.app!.id), { image: t.app!.image, path: t.app!.volumePath }, t.id)
      a.equal(t.category, 'Apps')
    }
  })

  test('deploying an app runs its image with a volume and the add-on wired in', async ({
    assert: a,
  }) => {
    const { operation, result, project, run, member } = await deployWordPress()
    a.equal(operation.status, 'succeeded', operation.error ?? '')
    a.equal(project.app, 'wordpress')
    a.equal(project.repoUrl, '')
    a.equal(project.containerPort, 80)
    a.isNull(result.buildOperationId)

    // The agent is told the app, never an image.
    a.equal(run.kind, 'container.run')
    a.equal(run.args.app, 'wordpress')
    a.equal(run.args.image, '')
    a.deepEqual(run.args.volumes, [{ name: `ra-vol-${project.slug}-data`, path: '/var/www/html' }])
    a.equal(run.args.containerPort, 80)
    a.match(run.args.env.WORDPRESS_DB_HOST, /^ra-addon-[a-z0-9-]+:3306$/)
    a.equal(run.args.env.WORDPRESS_DB_USER, 'app')
    a.isAbove(run.args.env.WORDPRESS_DB_PASSWORD.length, 16)
    a.include(run.args.env.DATABASE_URL, encodeURIComponent(run.args.env.WORDPRESS_DB_PASSWORD))

    // A stand-in build, deployed by the person who asked.
    const build = await Build.query().where('project_id', project.id).firstOrFail()
    a.equal(build.framework, 'app')
    a.equal(build.trigger, 'catalogue')
    const deployOp = await Operation.findOrFail(result.deployOperationId)
    a.equal(deployOp.name, 'project.deploy')
    a.equal(deployOp.actorId, member.id)
    a.equal(deployOp.status, 'succeeded', deployOp.error ?? '')
    const d = await Deployment.query().where('project_id', project.id).firstOrFail()
    a.equal(d.status, 'active')
  })

  test('a redeploy stops the old copy first and brings it back if the new one fails', async ({
    assert: a,
  }) => {
    const { project, token, member, run } = await deployWordPress()
    const build = await Build.query().where('project_id', project.id).firstOrFail()
    const { operation } = await engine.request(
      'project.deploy',
      { projectId: project.id, buildId: build.id, environment: 'production' },
      actorFromUser(member, 'ui')
    )
    const done = engine.drain()
    const stop = await nextJob(token)
    a.equal(stop.kind, 'container.remove')
    a.equal(stop.args.name, run.args.name)
    await reply(token, stop.id, true)
    const fresh = await nextJob(token)
    a.equal(fresh.kind, 'container.run')
    a.notEqual(fresh.args.name, run.args.name)
    await reply(token, fresh.id, false)
    // The old version starts again, on its own port and volume.
    const back = await nextJob(token)
    a.equal(back.kind, 'container.run')
    a.equal(back.args.name, run.args.name)
    a.deepEqual(back.args.volumes, run.args.volumes)
    await reply(token, back.id, true)
    await done
    await operation.refresh()
    a.equal(operation.status, 'failed')
    const old = await Deployment.query()
      .where('project_id', project.id)
      .where('container', run.args.name)
      .firstOrFail()
    a.equal(old.status, 'active')
    a.isNull(old.sleepingAt)
  })

  test('apps have no builds, copies, previews, workers or cron jobs', async ({ assert: a }) => {
    const { project, member } = await deployWordPress()
    const actor = actorFromUser(member, 'ui')
    const build = await Build.query().where('project_id', project.id).firstOrFail()
    const attempts: [string, Record<string, unknown>, RegExp][] = [
      ['project.build', { projectId: project.id }, /no code to build/],
      ['project.scale', { projectId: project.id, replicas: 2 }, /runs one copy/],
      [
        'project.deploy',
        { projectId: project.id, buildId: build.id, environment: 'preview' },
        /production only/,
      ],
      [
        'project.configure',
        { projectId: project.id, previewDomain: 'preview.example.com' },
        /no previews/,
      ],
      [
        'project.process.set',
        { projectId: project.id, name: 'queue', command: 'run queue' },
        /without extra processes/,
      ],
      [
        'project.cron.set',
        { projectId: project.id, name: 'nightly', schedule: '@daily', command: 'run it' },
        /without cron jobs/,
      ],
    ]
    for (const [name, input, why] of attempts) {
      const { operation } = await engine.request(name, input, actor)
      await engine.drain()
      await operation.refresh()
      // Idempotent ones are queued for a retry; either way nothing ran.
      a.include(['failed', 'queued'], operation.status, name)
      a.match(operation.error ?? '', why, name)
    }
  })

  test('link parts and the project URL', ({ assert: a }) => {
    const linked = { DATABASE_URL: 'mysql://app:p%40ss%2Fw@ra-addon-blog:3306/blog' }
    a.equal(fillLinks('${link:DATABASE_URL:host}', linked), 'ra-addon-blog')
    a.equal(fillLinks('${link:DATABASE_URL:port}', linked), '3306')
    a.equal(fillLinks('${link:DATABASE_URL:hostport}', linked), 'ra-addon-blog:3306')
    a.equal(fillLinks('${link:DATABASE_URL:user}', linked), 'app')
    a.equal(fillLinks('${link:DATABASE_URL:password}', linked), 'p@ss/w')
    a.equal(fillLinks('${link:DATABASE_URL:database}', linked), 'blog')
    a.equal(
      fillLinks('${project:url}/', {}, 'https://blog.example.com'),
      'https://blog.example.com/'
    )
    a.throws(() => fillLinks('${link:NOPE:host}', linked), /No linked add-on provides NOPE/)
    a.equal(urlFor('blog.example.com', 20001), 'https://blog.example.com')
    a.equal(urlFor(null, 20001), 'http://127.0.0.1:20001')
  })
})
