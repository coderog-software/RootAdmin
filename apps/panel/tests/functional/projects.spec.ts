import { createHmac } from 'node:crypto'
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
import Operation from '#models/operation'
import engine from '#services/operation_engine'
import { actorFromUser } from '#services/actor'
import { buildLog, normalizeRepoUrl, verifyPush } from '#services/builds'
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

const sign = (secret: string, body: string) =>
  createHmac('sha256', secret).update(body).digest('hex')

test.group('Projects and builds', (group) => {
  group.each.setup(() => testUtils.db().withGlobalTransaction())

  test('repository URLs must be https without credentials', ({ assert }) => {
    assert.equal(
      normalizeRepoUrl('https://github.com/acme/site.git/'),
      'https://github.com/acme/site.git'
    )
    for (const bad of [
      'http://github.com/acme/site',
      'https://user:pw@github.com/acme/site',
      'git@github.com:acme/site.git',
      'file:///etc/passwd',
      'https://github.com/acme/site?x=1',
    ]) {
      assert.isNull(normalizeRepoUrl(bad), bad)
    }
  })

  test('creating a project stores its secrets encrypted', async ({ assert }) => {
    const { serverId } = await enrolled()
    const { project } = await createProject(serverId, { gitToken: 'ghp_privateToken123' })
    assert.equal(project.slug, 'marketing-site')
    const row = await db.from('projects').where('id', project.id).first()
    assert.notInclude(row.git_token, 'ghp_privateToken123')
    assert.equal(project.revealGitToken(), 'ghp_privateToken123')
    assert.isAbove(project.revealWebhookSecret()!.length, 20)

    // A second project with the same name gets its own slug.
    const user = await User.findByOrFail('email', 'dev@example.com')
    const { operation } = await engine.request(
      'project.create',
      {
        name: 'Marketing Site',
        repoUrl: 'https://github.com/acme/site.git',
        branch: 'main',
        serverId,
      },
      actorFromUser(user, 'ui')
    )
    await engine.drain()
    await operation.refresh()
    assert.equal(JSON.parse(operation.result!).slug, 'marketing-site-2')

    await assert.rejects(() =>
      engine.request(
        'project.create',
        { name: 'x1', repoUrl: 'http://evil.example/x', branch: 'main', serverId },
        actorFromUser(user, 'ui')
      )
    )
    await assert.rejects(() =>
      engine.request(
        'project.create',
        {
          name: 'x2',
          repoUrl: 'https://github.com/a/b',
          branch: '--upload-pack=sh',
          serverId,
        },
        actorFromUser(user, 'ui')
      )
    )
  })

  test('a build runs on the agent, streams its log and records the result', async ({ assert }) => {
    const { serverId, token } = await enrolled()
    const { project, user } = await createProject(serverId, { gitToken: 'ghp_privateToken123' })
    await engine.request(
      'project.env.set',
      { projectId: project.id, environment: 'production', key: 'API_KEY', value: 'sk-live-123' },
      actorFromUser(user, 'ui')
    )
    await engine.drain()
    const { operation } = await engine.request(
      'project.build',
      { projectId: project.id },
      actorFromUser(user, 'ui')
    )
    const running = engine.drain()
    const job = await nextJob(token)
    assert.equal(job.kind, 'build.run')
    assert.equal(job.args.repoUrl, 'https://github.com/acme/site.git')
    assert.equal(job.args.token, 'ghp_privateToken123')
    assert.equal(job.args.image, 'rootadmin/marketing-site:1')
    // Automatic runtime: the server picks native or Docker (M19).
    assert.equal(job.args.engine, '')
    assert.notProperty(job.args, 'tenant', 'no customer, no slice')

    // Arguments (with the token) are encrypted at rest.
    const stored = await db.from('server_jobs').where('id', job.id).first()
    assert.notInclude(stored.args, 'ghp_privateToken123')

    const log = await agentApi(`/jobs/${job.id}/log`, token, {
      method: 'POST',
      body: JSON.stringify({ text: '==> Cloning\n' }),
    })
    assert.equal(log.status, 200)
    await agentApi(`/jobs/${job.id}/log`, token, {
      method: 'POST',
      body: JSON.stringify({ text: '==> Built\n' }),
    })
    const build = await Build.findByOrFail('project_id', project.id)
    assert.equal(build.status, 'running')
    assert.equal(await buildLog(build), '==> Cloning\n==> Built\n')

    // Another server cannot write to this job's log.
    const other = await enrolled()
    const foreign = await agentApi(`/jobs/${job.id}/log`, other.token, {
      method: 'POST',
      body: JSON.stringify({ text: 'injected' }),
    })
    assert.equal(foreign.status, 404)

    await agentApi(`/jobs/${job.id}`, token, {
      method: 'POST',
      body: JSON.stringify({
        ok: true,
        output: {
          commit: '0123456789abcdef0123456789abcdef01234567',
          message: 'Add homepage',
          framework: 'static',
          image: 'rootadmin/marketing-site:1',
          // M15: what the build contains (stored for vulnerability checks).
          inventory: {
            lockfiles: ['package-lock.json'],
            app: [['npm', 'lodash', '4.17.20'], ['bad']],
            os: 'debian 12',
            osPackages: [['Debian:12', 'openssl', '3.0.11-1~deb12u2']],
          },
        },
      }),
    })

    // Auto-deploy: the agent is asked to run the image.
    const run = await nextJob(token)
    assert.equal(run.kind, 'container.run')
    const args = run.args as unknown as {
      name: string
      image: string
      port: number
      containerPort: number
      env: Record<string, string>
    }
    assert.equal(args.name, 'ra-marketing-site-prod-1')
    assert.equal(args.image, 'rootadmin/marketing-site:1')
    assert.equal(args.port, 20000)
    assert.equal(args.containerPort, 8080)
    assert.notProperty(args, 'tenant')
    assert.deepEqual(args.env, { PORT: '8080', API_KEY: 'sk-live-123' })
    const built = await Build.findByOrFail('project_id', project.id)
    assert.deepEqual(JSON.parse(built.inventory!).app, [['npm', 'lodash', '4.17.20']])
    assert.isNull(built.scan, 'checks are off by default: nothing is sent to OSV')
    const runRow = await db.from('server_jobs').where('id', run.id).first()
    assert.notInclude(runRow.args, 'sk-live-123')
    await agentApi(`/jobs/${run.id}`, token, {
      method: 'POST',
      body: JSON.stringify({ ok: true, output: { healthy: true } }),
    })

    await running
    await operation.refresh()
    assert.equal(operation.status, 'succeeded', operation.error ?? '')
    const first = await Deployment.findByOrFail('project_id', project.id)
    assert.equal(first.status, 'active')
    assert.equal(first.environment, 'production')

    // Redeploying (a rollback looks the same) starts a new container, then retires the old one.
    const again = await engine.request(
      'project.deploy',
      { projectId: project.id, buildId: first.buildId, environment: 'production' },
      actorFromUser(user, 'ui')
    )
    const running2 = engine.drain()
    const run2 = await nextJob(token)
    assert.equal(run2.kind, 'container.run')
    assert.equal((run2.args as unknown as { port: number }).port, 20001)
    await agentApi(`/jobs/${run2.id}`, token, {
      method: 'POST',
      body: JSON.stringify({ ok: true, output: { healthy: true } }),
    })
    const rm = await nextJob(token)
    assert.equal(rm.kind, 'container.remove')
    assert.equal(rm.args.name, 'ra-marketing-site-prod-1')
    await agentApi(`/jobs/${rm.id}`, token, {
      method: 'POST',
      body: JSON.stringify({ ok: true, output: { removed: true } }),
    })
    await running2
    await again.operation.refresh()
    assert.equal(again.operation.status, 'succeeded', again.operation.error ?? '')
    await first.refresh()
    assert.equal(first.status, 'superseded')

    await build.refresh()
    assert.equal(build.status, 'succeeded')
    assert.equal(build.number, 1)
    assert.equal(build.framework, 'static')
    assert.equal(build.commitMessage, 'Add homepage')
    assert.isNotNull(build.finishedAt)
  })

  test('push webhooks are verified per provider', async ({ assert }) => {
    const { serverId } = await enrolled()
    const { project } = await createProject(serverId)
    const secret = project.revealWebhookSecret()!
    const sha = 'a'.repeat(40)
    const body = JSON.stringify({ ref: 'refs/heads/main', after: sha })
    const hook = (headers: Record<string, string>, payload = body) =>
      fetch(`${base()}/hooks/git/${project.id}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...headers },
        body: payload,
      })

    const forged = await hook({
      'X-GitHub-Event': 'push',
      'X-Hub-Signature-256': `sha256=${sign('wrong', body)}`,
    })
    assert.equal(forged.status, 401)
    const unsigned = await hook({ 'X-GitHub-Event': 'push' })
    assert.equal(unsigned.status, 401)

    const ping = await hook({
      'X-GitHub-Event': 'ping',
      'X-Hub-Signature-256': `sha256=${sign(secret, body)}`,
    })
    assert.equal(ping.status, 200)

    const otherBranch = JSON.stringify({ ref: 'refs/heads/dev', after: sha })
    const ignored = await hook(
      {
        'X-GitHub-Event': 'push',
        'X-Hub-Signature-256': `sha256=${sign(secret, otherBranch)}`,
      },
      otherBranch
    )
    assert.equal(ignored.status, 202)
    assert.equal(((await ignored.json()) as { action: string }).action, 'ignored')

    const github = await hook({
      'X-GitHub-Event': 'push',
      'X-Hub-Signature-256': `sha256=${sign(secret, body)}`,
    })
    assert.equal(github.status, 202)
    const { operationId } = (await github.json()) as { operationId: string }
    const op = await Operation.findOrFail(operationId)
    assert.equal(op.name, 'project.build')
    assert.equal(op.actorKind, 'system')
    assert.equal(JSON.parse(op.input).commit, sha)

    const gitlab = await hook({ 'X-Gitlab-Event': 'Push Hook', 'X-Gitlab-Token': secret })
    assert.equal(gitlab.status, 202)
    const gitea = await hook({ 'X-Gitea-Event': 'push', 'X-Gitea-Signature': sign(secret, body) })
    assert.equal(gitea.status, 202)
    const badGitlab = await hook({ 'X-Gitlab-Event': 'Push Hook', 'X-Gitlab-Token': 'nope' })
    assert.equal(badGitlab.status, 401)

    // Unknown project looks the same as a bad signature.
    const missing = await fetch(`${base()}/hooks/git/${crypto.randomUUID()}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body,
    })
    assert.equal(missing.status, 401)
  })

  test('verifyPush reads deletes and ignores non-push events', ({ assert }) => {
    const del = JSON.stringify({ ref: 'refs/heads/main', after: '0'.repeat(40), deleted: true })
    const out = verifyPush(
      { 'x-hub-signature-256': `sha256=${sign('s', del)}`, 'x-github-event': 'push' },
      del,
      's'
    )
    assert.deepInclude(out, { deleted: true, commit: null, branch: 'main' })
    const tag = JSON.stringify({ ref: 'refs/tags/v1', after: 'b'.repeat(40) })
    assert.deepEqual(
      verifyPush(
        { 'x-hub-signature-256': `sha256=${sign('s', tag)}`, 'x-github-event': 'push' },
        tag,
        's'
      ),
      { ping: true, provider: 'github' }
    )
  })
})

test.group('Deployments', (group) => {
  group.each.setup(() => testUtils.db().withGlobalTransaction())

  test('a failed health check never takes traffic', async ({ assert }) => {
    const { serverId, token } = await enrolled()
    const { project, user } = await createProject(serverId)
    project.productionDomain = 'app.example.com'
    await project.save()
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
      actorFromUser(user, 'ui')
    )
    const running = engine.drain()
    const run = await nextJob(token)
    assert.equal((run.args as unknown as { containerPort: number }).containerPort, 3000)
    await agentApi(`/jobs/${run.id}`, token, {
      method: 'POST',
      body: JSON.stringify({ ok: false, error: 'the app exited during start-up' }),
    })
    await running
    await operation.refresh()
    assert.equal(operation.status, 'failed')
    const d = await Deployment.findByOrFail('project_id', project.id)
    assert.equal(d.status, 'failed')
    // No route was created for the failed deployment.
    const domains = await db.from('domains').where('hostname', 'app.example.com')
    assert.lengthOf(domains, 0)
  })

  test('preview hostnames come from the branch', async ({ assert }) => {
    const { branchSlug, hostnameFor } = await import('#services/deploys')
    assert.equal(branchSlug('Feature/New_Login!!'), 'feature-new-login')
    const p = new Project()
    p.merge({ productionDomain: 'app.example.com', previewDomain: 'preview.example.com' })
    assert.equal(hostnameFor(p, 'preview', 'feat/x'), 'feat-x.preview.example.com')
    assert.equal(hostnameFor(p, 'production', 'main'), 'app.example.com')
  })

  test('env var values must be one line and names valid', async ({ assert }) => {
    const { serverId } = await enrolled()
    const { project, user } = await createProject(serverId)
    for (const input of [
      { key: 'BAD-NAME', value: 'x' },
      { key: 'OK', value: 'two\nlines' },
    ]) {
      await assert.rejects(() =>
        engine.request(
          'project.env.set',
          { projectId: project.id, environment: 'production', ...input },
          actorFromUser(user, 'ui')
        )
      )
    }
  })
})

test.group('Runtimes: cron, workers, limits', (group) => {
  group.each.setup(() => testUtils.db().withGlobalTransaction())

  test('cron schedules and command lines parse like cron and a shell, without a shell', async ({
    assert,
  }) => {
    const { parseCron, cronMatches, nextRun, splitCommand, validCron } =
      await import('#services/cron')
    const at = (s: string) => new Date(`${s}Z`)
    const every5 = parseCron('*/5 * * * *')
    assert.isTrue(cronMatches(every5, at('2026-12-12T10:15:00')))
    assert.isFalse(cronMatches(every5, at('2026-12-12T10:16:00')))
    const weekdays = parseCron('30 9 * * 1-5')
    assert.isTrue(cronMatches(weekdays, at('2026-12-14T09:30:00'))) // Monday
    assert.isFalse(cronMatches(weekdays, at('2026-12-13T09:30:00'))) // Sunday
    assert.isTrue(cronMatches(parseCron('@daily'), at('2026-12-13T00:00:00')))
    assert.isTrue(cronMatches(parseCron('0 0 * * 7'), at('2026-12-13T00:00:00')))
    assert.equal(
      nextRun('0 * * * *', at('2026-12-12T10:15:00'))!.toISOString(),
      '2026-12-12T11:00:00.000Z'
    )
    for (const bad of ['* * * *', '61 * * * *', '*/0 * * * *', 'a b c d e', '5-1 * * * *']) {
      assert.isFalse(validCron(bad), bad)
    }
    assert.deepEqual(splitCommand(`php artisan report --to="ops team" 'a b' c\\ d`), [
      'php',
      'artisan',
      'report',
      '--to=ops team',
      'a b',
      'c d',
    ])
    assert.deepEqual(splitCommand('echo $HOME; rm -rf /'), ['echo', '$HOME;', 'rm', '-rf', '/'])
    assert.throws(() => splitCommand('echo "oops'))
  })

  test('a deploy starts workers with limits and the health path; a broken worker fails it', async ({
    assert,
  }) => {
    const { serverId, token } = await enrolled()
    const { project, user } = await createProject(serverId)
    const actor = actorFromUser(user, 'ui')
    await engine.request(
      'project.configure',
      { projectId: project.id, healthPath: '/health', memoryMb: 256, cpus: 0.5 },
      actor
    )
    await engine.request(
      'project.process.set',
      { projectId: project.id, name: 'queue', command: 'php artisan queue:work --tries=3' },
      actor
    )
    await engine.drain()
    const build = await Build.create({
      projectId: project.id,
      number: 1,
      status: 'succeeded',
      trigger: 'manual',
      branch: 'main',
      framework: 'laravel',
      image: 'rootadmin/marketing-site:1',
    })
    const ok = (id: string) =>
      agentApi(`/jobs/${id}`, token, {
        method: 'POST',
        body: JSON.stringify({ ok: true, output: {} }),
      })

    const { operation } = await engine.request(
      'project.deploy',
      { projectId: project.id, buildId: build.id, environment: 'production' },
      actor
    )
    const running = engine.drain()
    const web = await nextJob(token)
    const webArgs = web.args as unknown as Record<string, unknown>
    assert.equal(webArgs.healthPath, '/health')
    assert.equal(webArgs.containerPort, 8080) // laravel
    assert.deepEqual(webArgs.limits, { memoryMb: 256, cpus: 0.5 })
    await ok(web.id)
    const worker = await nextJob(token)
    const workerArgs = worker.args as unknown as Record<string, unknown>
    assert.equal(workerArgs.name, 'ra-marketing-site-prod-1-w-queue')
    assert.isTrue(workerArgs.worker)
    assert.deepEqual(workerArgs.command, ['php', 'artisan', 'queue:work', '--tries=3'])
    await ok(worker.id)
    await running
    await operation.refresh()
    assert.equal(operation.status, 'succeeded', operation.error ?? '')
    const first = await Deployment.findByOrFail('project_id', project.id)
    assert.deepEqual(JSON.parse(first.workers!), ['ra-marketing-site-prod-1-w-queue'])

    // Second deploy: the worker fails, so the new containers go and the live one stays.
    const again = await engine.request(
      'project.deploy',
      { projectId: project.id, buildId: build.id, environment: 'production' },
      actor
    )
    const running2 = engine.drain()
    const web2 = await nextJob(token)
    await ok(web2.id)
    const badWorker = await nextJob(token)
    await agentApi(`/jobs/${badWorker.id}`, token, {
      method: 'POST',
      body: JSON.stringify({ ok: false, error: 'the worker exited during start-up' }),
    })
    const rm = await nextJob(token)
    const removed = [rm.args.name]
    await ok(rm.id)
    await running2
    await again.operation.refresh()
    assert.equal(again.operation.status, 'failed')
    assert.include(again.operation.error!, 'Worker "queue"')
    assert.deepEqual(removed, ['ra-marketing-site-prod-2'])
    await first.refresh()
    assert.equal(first.status, 'active')
  })

  test('the scheduler runs due cron jobs once per minute in the live image', async ({ assert }) => {
    const { default: scheduler } = await import('#services/scheduler')
    const { serverId, token } = await enrolled()
    const { project, user } = await createProject(serverId)
    const build = await Build.create({
      projectId: project.id,
      number: 1,
      status: 'succeeded',
      trigger: 'manual',
      branch: 'main',
      framework: 'node',
      image: 'rootadmin/marketing-site:1',
    })
    await Deployment.create({
      projectId: project.id,
      buildId: build.id,
      serverId,
      number: 1,
      environment: 'production',
      branch: 'main',
      status: 'active',
      container: 'ra-marketing-site-prod-1',
      port: 20000,
    })
    await engine.request(
      'project.cron.set',
      { projectId: project.id, name: 'report', schedule: '*/5 * * * *', command: 'node report.js' },
      actorFromUser(user, 'ui')
    )
    await engine.drain()
    const at = new Date('2026-12-12T10:15:20Z')
    assert.equal(await scheduler.tick(new Date('2026-12-12T10:16:00Z')), 0)
    assert.equal(await scheduler.tick(at), 1)
    assert.equal(await scheduler.tick(at), 0, 'same minute must not run twice')

    const running = engine.drain()
    const job = await nextJob(token)
    assert.equal(job.kind, 'container.once')
    const args = job.args as unknown as Record<string, unknown>
    assert.equal(args.image, 'rootadmin/marketing-site:1')
    assert.deepEqual(args.command, ['node', 'report.js'])
    await agentApi(`/jobs/${job.id}`, token, {
      method: 'POST',
      body: JSON.stringify({ ok: true, output: { exitCode: 0, output: 'sent' } }),
    })
    await running
    const { default: CronJob } = await import('#models/cron_job')
    const cron = await CronJob.findByOrFail('name', 'report')
    assert.equal(cron.lastStatus, 'succeeded')
    const op = await Operation.findOrFail(cron.lastOperationId!)
    assert.equal(op.actorName, 'Scheduler')
  })
  test('the runtime picks the build engine: automatic, native or Docker (M19)', async ({
    assert,
  }) => {
    const { serverId, token } = await enrolled()
    const { project, user } = await createProject(serverId)
    const actor = actorFromUser(user, 'ui')
    assert.equal(project.runtime ?? 'auto', 'auto')
    await engine.request('project.configure', { projectId: project.id, runtime: 'native' }, actor)
    await engine.drain()
    await project.refresh()
    assert.equal(project.runtime, 'native')
    await assert.rejects(() =>
      engine.request('project.configure', { projectId: project.id, runtime: 'podman' }, actor)
    )
    await engine.request('project.build', { projectId: project.id }, actor)
    const running = engine.drain()
    const job = await nextJob(token)
    assert.equal(job.args.engine, 'native')
    await agentApi(`/jobs/${job.id}`, token, {
      method: 'POST',
      body: JSON.stringify({ ok: false, error: 'stop here' }),
    })
    await running
  })
})
