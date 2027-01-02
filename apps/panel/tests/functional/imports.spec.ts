import { test } from '@japa/runner'
import { DateTime } from 'luxon'
import testUtils from '@adonisjs/core/services/test_utils'
import User from '#models/user'
import Server from '#models/server'
import Project from '#models/project'
import Operation from '#models/operation'
import EnvVar from '#models/env_var'
import engine from '#services/operation_engine'
import { actorFromUser } from '#services/actor'
import { useImportTransport } from '#services/imports'
import env from '#start/env'
import '#app/operations/index'

/** M18: imports from Vercel and Netlify, against fake APIs. */

const TOKEN = 'tok_secret_1234567890'

const vercel: Record<string, unknown> = {
  '/v10/projects?limit=100': {
    projects: [
      {
        id: 'prj_web',
        name: 'Web shop',
        framework: 'nextjs',
        rootDirectory: 'apps/web',
        link: { type: 'github', org: 'acme', repo: 'shop', productionBranch: 'main' },
      },
      { id: 'prj_cli', name: 'Uploaded', framework: null, rootDirectory: null },
    ],
    pagination: { count: 2, next: null },
  },
  '/v9/projects/prj_web': {
    id: 'prj_web',
    name: 'Web shop',
    framework: 'nextjs',
    rootDirectory: 'apps/web',
    link: { type: 'github', org: 'acme', repo: 'shop', productionBranch: 'main' },
  },
  '/v9/projects/prj_web/domains?production=true&redirects=false': {
    domains: [{ name: 'shop.example.com' }, { name: 'web-shop.vercel.app' }],
    pagination: { count: 2, next: null, prev: null },
  },
  '/v9/projects/prj_cli/domains?production=true&redirects=false': { domains: [] },
  '/v10/projects/prj_web/env': {
    envs: [
      {
        id: 'e1',
        key: 'API_URL',
        type: 'plain',
        value: 'https://api.example.com',
        target: ['production', 'preview'],
      },
      {
        id: 'e2',
        key: 'DATABASE_URL',
        type: 'encrypted',
        value: 'ENCRYPTED',
        target: ['production'],
      },
      { id: 'e3', key: 'STRIPE_KEY', type: 'sensitive', value: '', target: ['production'] },
      {
        id: 'e4',
        key: 'FEATURE',
        type: 'plain',
        value: 'x',
        target: ['preview'],
        gitBranch: 'beta',
      },
      { id: 'e5', key: 'DEV_ONLY', type: 'plain', value: 'd', target: ['development'] },
    ],
  },
  '/v10/projects/prj_cli/env': { envs: [] },
  '/v1/projects/prj_web/env/e2': {
    id: 'e2',
    key: 'DATABASE_URL',
    type: 'encrypted',
    decrypted: true,
    value: 'postgres://u:p@db.example.com/shop',
  },
}

const netlify: Record<string, unknown> = {
  '/api/v1/sites?filter=all&per_page=100&page=1': [
    {
      id: 'site-1',
      name: 'docs',
      account_id: 'acc1',
      custom_domain: 'docs.example.com',
      domain_aliases: ['www.docs.example.com'],
      build_settings: {
        repo_url: 'https://gitlab.com/acme/docs',
        repo_branch: 'trunk',
        base: 'site/',
      },
    },
  ],
  '/api/v1/sites/site-1': {
    id: 'site-1',
    name: 'docs',
    account_id: 'acc1',
    custom_domain: 'docs.example.com',
    build_settings: {
      repo_url: 'https://gitlab.com/acme/docs',
      repo_branch: 'trunk',
      base: 'site/',
    },
  },
  '/api/v1/accounts/acc1/env?site_id=site-1': [
    {
      key: 'SEARCH_URL',
      scopes: ['builds', 'runtime'],
      is_secret: false,
      values: [
        { context: 'all', value: 'https://search.example.com' },
        { context: 'deploy-preview', value: 'https://staging-search.example.com' },
      ],
    },
    {
      key: 'API_SECRET',
      scopes: ['runtime'],
      is_secret: true,
      values: [{ context: 'production', value: '****' }],
    },
    {
      key: 'BRANCHY',
      scopes: ['builds'],
      values: [{ context: 'branch', context_parameter: 'x', value: '1' }],
    },
  ],
}

function fake(provider: 'vercel' | 'netlify', calls: string[] = []) {
  const table = provider === 'vercel' ? vercel : netlify
  const origin = provider === 'vercel' ? 'https://api.vercel.com' : 'https://api.netlify.com'
  useImportTransport(async (url, headers) => {
    if (headers.Authorization !== `Bearer ${TOKEN}`) return { status: 401, body: '{}' }
    const path = url.slice(origin.length)
    calls.push(path)
    if (!(path in table)) return { status: 404, body: '{}' }
    return { status: 200, body: JSON.stringify(table[path]) }
  })
  return calls
}

/** Answer the agent's next job with a failure (the build is not part of these tests). */
async function failNextJob(token: string, kind: string) {
  const api = (path: string, init: RequestInit = {}) =>
    fetch(`http://${env.get('HOST')}:${env.get('PORT')}/agent/v1${path}`, {
      ...init,
      headers: {
        'Accept': 'application/json',
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${token}`,
      },
    })
  for (let i = 0; i < 40; i++) {
    const res = await api('/jobs')
    const body = (await res.json()) as { jobs?: { id: string; kind: string }[] }
    const job = body.jobs?.[0]
    if (!job) continue
    if (job.kind !== kind) throw new Error(`unexpected job ${job.kind}`)
    await api(`/jobs/${job.id}`, {
      method: 'POST',
      body: JSON.stringify({ ok: false, error: 'not here' }),
    })
    return
  }
  throw new Error('no job arrived')
}

async function world() {
  const server = new Server()
  server.merge({ name: 'web-1', enrolledAt: DateTime.now(), lastSeenAt: DateTime.now() })
  await server.save()
  const agentToken = server.issueAgentToken()
  await server.save()
  const member = await User.create({
    email: 'dev@imports.example',
    password: 'a-long-passphrase',
    role: 'member',
  })
  return { server, member, agentToken, actor: actorFromUser(member, 'ui') }
}

async function run(name: string, input: Record<string, unknown>, actor: any) {
  const { operation } = await engine.request(name, input, actor)
  await engine.drain()
  await operation.refresh()
  return operation
}

test.group('Imports (M18)', (group) => {
  group.each.setup(() => testUtils.db().withGlobalTransaction())
  group.each.teardown(() => useImportTransport(null))

  test('preview lists Vercel projects with names only', async ({ assert }) => {
    const { actor } = await world()
    fake('vercel')
    const op = await run('import.preview', { provider: 'vercel', token: TOKEN }, actor)
    assert.equal(op.status, 'succeeded', op.error ?? '')
    const { projects } = JSON.parse(op.result!)
    assert.lengthOf(projects, 2)
    const web = projects[0]
    assert.equal(web.repoUrl, 'https://github.com/acme/shop')
    assert.equal(web.rootDir, 'apps/web')
    assert.deepEqual(web.domains, ['shop.example.com'])
    assert.deepEqual(web.variables, ['API_URL', 'DATABASE_URL'])
    assert.deepEqual(web.hidden, ['STRIPE_KEY'])
    assert.deepEqual(web.skipped, ['FEATURE'])
    assert.isTrue(web.importable)
    assert.isFalse(projects[1].importable)
    // No values in the result, and the token is not stored in the clear.
    assert.notInclude(op.result!, 'api.example.com')
    assert.notInclude(op.result!, 'postgres://')
    const stored = await Operation.findOrFail(op.id)
    assert.notInclude(JSON.stringify(stored.$attributes), TOKEN)
  })

  test('import creates projects with their variables and starts builds', async ({ assert }) => {
    const { server, member, actor, agentToken } = await world()
    const calls = fake('vercel')
    const { operation: op } = await engine.request(
      'import.run',
      {
        provider: 'vercel',
        token: TOKEN,
        sourceIds: ['prj_web', 'prj_cli'],
        serverId: server.id,
        domains: true,
      },
      actor
    )
    const done = engine.drain()
    await failNextJob(agentToken, 'build.run')
    await done
    await op.refresh()
    assert.equal(op.status, 'succeeded', op.error ?? '')
    const result = JSON.parse(op.result!)
    assert.equal(result.imported, 1)
    assert.equal(result.failed, 1)
    assert.match(result.projects[1].error, /Vercel project prj_cli was not found|Git repository/)
    const r = result.projects[0]
    assert.deepEqual(r.setByHand, ['STRIPE_KEY'])
    assert.equal(r.domain, 'shop.example.com')
    assert.notInclude(op.result!, 'postgres://')

    const project = await Project.findOrFail(r.projectId)
    assert.equal(project.repoUrl, 'https://github.com/acme/shop')
    assert.equal(project.branch, 'main')
    assert.equal(project.rootDir, 'apps/web')
    assert.equal(project.productionDomain, 'shop.example.com')
    const vars = await EnvVar.query().where('project_id', project.id)
    const value = (key: string, environment: string) =>
      vars.find((v) => v.key === key && v.environment === environment)?.revealValue()
    assert.equal(value('API_URL', 'production'), 'https://api.example.com')
    assert.equal(value('API_URL', 'preview'), 'https://api.example.com')
    assert.equal(value('DATABASE_URL', 'production'), 'postgres://u:p@db.example.com/shop')
    assert.isUndefined(value('DATABASE_URL', 'preview'))
    assert.isUndefined(value('STRIPE_KEY', 'production'))
    assert.include(calls, '/v1/projects/prj_web/env/e2')

    const build = await Operation.findOrFail(r.buildOperationId)
    assert.equal(build.name, 'project.build')
    assert.equal(build.actorId, member.id)
  })

  test('Netlify sites: contexts, secrets and base directory', async ({ assert }) => {
    const { server, actor } = await world()
    fake('netlify')
    const preview = await run('import.preview', { provider: 'netlify', token: TOKEN }, actor)
    const site = JSON.parse(preview.result!).projects[0]
    assert.equal(site.repoUrl, 'https://gitlab.com/acme/docs')
    assert.equal(site.branch, 'trunk')
    assert.equal(site.rootDir, 'site')
    assert.deepEqual(site.domains, ['docs.example.com', 'www.docs.example.com'])
    assert.deepEqual(site.hidden, ['API_SECRET'])
    assert.deepEqual(site.skipped, ['BRANCHY'])

    const op = await run(
      'import.run',
      {
        provider: 'netlify',
        token: TOKEN,
        sourceIds: ['site-1'],
        serverId: server.id,
        build: false,
      },
      actor
    )
    const r = JSON.parse(op.result!).projects[0]
    assert.isTrue(r.imported, r.error)
    assert.isNull(r.domain)
    assert.isNull(r.buildOperationId)
    const vars = await EnvVar.query().where('project_id', r.projectId)
    const value = (environment: string) =>
      vars.find((v) => v.key === 'SEARCH_URL' && v.environment === environment)?.revealValue()
    assert.equal(value('production'), 'https://search.example.com')
    assert.equal(value('preview'), 'https://staging-search.example.com')
  })

  test('a bad token, a viewer and a customer are refused', async ({ assert }) => {
    const { actor } = await world()
    fake('vercel')
    const op = await run('import.preview', { provider: 'vercel', token: 'wrong-token-123' }, actor)
    assert.equal(op.status, 'failed')
    assert.match(op.error ?? '', /refused the token/)
    assert.notInclude(op.error ?? '', 'wrong-token-123')

    const viewer = await User.create({
      email: 'look@imports.example',
      password: 'a-long-passphrase',
      role: 'viewer',
    })
    await assert.rejects(
      () =>
        engine.request(
          'import.preview',
          { provider: 'vercel', token: TOKEN },
          actorFromUser(viewer, 'ui')
        ),
      /role/i
    )
  })
})
