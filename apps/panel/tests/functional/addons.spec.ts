import { test } from '@japa/runner'
import { DateTime } from 'luxon'
import testUtils from '@adonisjs/core/services/test_utils'
import db from '@adonisjs/lucid/services/db'
import env from '#start/env'
import User from '#models/user'
import Server from '#models/server'
import Project from '#models/project'
import Addon from '#models/addon'
import Build from '#models/build'
import engine from '#services/operation_engine'
import { actorFromUser } from '#services/actor'
import { connectionEnv } from '#services/addons'
import { envFor } from '#services/deploys'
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

async function enrolled(name = 'db-1') {
  const server = new Server()
  server.merge({ name, enrolledAt: DateTime.now(), lastSeenAt: DateTime.now() })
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

const reply = (token: string, id: string, ok = true) =>
  agentApi(`/jobs/${id}`, token, {
    method: 'POST',
    body: JSON.stringify(ok ? { ok: true, output: { ready: true } } : { ok: false, error: 'boom' }),
  })

async function users() {
  const member = await User.create({
    email: 'dev@example.com',
    password: 'a-long-passphrase',
    role: 'member',
  })
  const admin = await User.create({
    email: 'ops@example.com',
    password: 'a-long-passphrase',
    role: 'admin',
  })
  return { member: actorFromUser(member, 'ui'), admin: actorFromUser(admin, 'ui') }
}

type Actor = ReturnType<typeof actorFromUser>

/** Request an operation, answer its agent jobs, and return the finished operation. */
async function run(name: string, input: Record<string, unknown>, actor: Actor, token?: string) {
  const { operation } = await engine.request(name, input, actor)
  const done = engine.drain()
  const jobs: AgentJob[] = []
  if (token) {
    const job = await nextJob(token)
    jobs.push(job)
    await reply(token, job.id)
  }
  await done
  await operation.refresh()
  return { operation, jobs }
}

async function createAddon(token: string, serverId: string, actor: Actor, extra = {}) {
  const { operation, jobs } = await run(
    'addon.create',
    { name: 'Shop DB', kind: 'postgres', serverId, ...extra },
    actor,
    token
  )
  if (operation.status !== 'succeeded') throw new Error(operation.error ?? operation.status)
  const { addonId } = JSON.parse(operation.result!) as { addonId: string }
  return { addon: await Addon.findOrFail(addonId), job: jobs[0] }
}

async function project(serverId: string, slug = 'shop') {
  return Project.create({
    name: slug,
    slug,
    repoUrl: `https://github.com/acme/${slug}.git`,
    branch: 'main',
    rootDir: '',
    serverId,
    webhookSecret: 'x',
  })
}

test.group('Databases and storage', (group) => {
  group.each.setup(() => testUtils.db().withGlobalTransaction())

  test('creating a database runs it on the agent with generated, encrypted credentials', async ({
    assert,
  }) => {
    const { serverId, token } = await enrolled()
    const { member } = await users()
    const { addon, job } = await createAddon(token, serverId, member)

    assert.equal(job.kind, 'addon.run')
    assert.equal(job.args.name, 'ra-addon-shop-db')
    assert.equal(job.args.kind, 'postgres')
    assert.equal(job.args.version, '18')
    assert.equal(job.args.user, 'app')
    assert.equal(job.args.database, 'shop_db')
    assert.match(String(job.args.password), /^[0-9a-f]{48}$/)
    assert.isFalse(job.args.recreate)
    assert.equal(addon.status, 'running')

    // Stored encrypted: the raw column never holds the password.
    const row = await db.from('addons').where('id', addon.id).first()
    assert.notInclude(row.secrets, String(job.args.password))
    assert.equal(addon.revealSecrets().password, job.args.password)
    // Job arguments are sealed at rest too.
    const stored = await db.from('server_jobs').where('id', job.id).first()
    assert.notInclude(stored.args, String(job.args.password))
  })

  test('kinds and versions are checked; a failed start is recorded', async ({ assert }) => {
    const { serverId, token } = await enrolled()
    const { member } = await users()
    await assert.rejects(() =>
      engine.request('addon.create', { name: 'x', kind: 'mongodb', serverId }, member)
    )
    const bad = await run(
      'addon.create',
      { name: 'old', kind: 'mysql', serverId, version: '5.7' },
      member
    )
    assert.equal(bad.operation.status, 'failed')
    assert.include(bad.operation.error!, 'version must be one of 8.4')

    const { operation } = await engine.request(
      'addon.create',
      { name: 'Cache', kind: 'valkey', serverId },
      member
    )
    const done = engine.drain()
    const job = await nextJob(token)
    await reply(token, job.id, false)
    await done
    await operation.refresh()
    assert.equal(operation.status, 'failed')
    const addon = await Addon.findByOrFail('slug', 'cache')
    assert.equal(addon.status, 'failed')
    assert.equal(addon.lastError, 'boom')
  })

  test('linking injects connection variables at deploy, on the private network', async ({
    assert,
  }) => {
    const { serverId, token } = await enrolled()
    const { member } = await users()
    const { addon } = await createAddon(token, serverId, member)
    const shop = await project(serverId)

    const linked = await run('addon.link', { addonId: addon.id, projectId: shop.id }, member)
    assert.equal(linked.operation.status, 'succeeded', linked.operation.error ?? '')
    const pw = addon.revealSecrets().password
    let vars = await envFor(shop, 'production', 8080)
    assert.equal(vars.DATABASE_URL, `postgres://app:${pw}@ra-addon-shop-db:5432/shop_db`)
    assert.equal(vars.PORT, '8080')

    // A project's own variable wins over the add-on's.
    await run(
      'project.env.set',
      { projectId: shop.id, environment: 'production', key: 'DATABASE_URL', value: 'sqlite://x' },
      member
    )
    vars = await envFor(shop, 'production', 8080)
    assert.equal(vars.DATABASE_URL, 'sqlite://x')

    // Two of a kind need a prefix.
    const { addon: second } = await createAddon(token, serverId, member, { name: 'Analytics' })
    const clash = await run('addon.link', { addonId: second.id, projectId: shop.id }, member)
    assert.equal(clash.operation.status, 'failed')
    assert.include(clash.operation.error!, 'DATABASE_URL already comes from Shop DB')
    const prefixed = await run(
      'addon.link',
      { addonId: second.id, projectId: shop.id, prefix: 'analytics' },
      member
    )
    assert.equal(prefixed.operation.status, 'succeeded', prefixed.operation.error ?? '')
    vars = await envFor(shop, 'production', 8080)
    assert.include(vars.ANALYTICS_DATABASE_URL, '@ra-addon-analytics:5432/analytics')

    // Deploys join the private network.
    const build = await Build.create({
      projectId: shop.id,
      number: 1,
      status: 'succeeded',
      trigger: 'manual',
      branch: 'main',
      framework: 'node',
      image: 'rootadmin/shop:1',
    })
    const { operation } = await engine.request(
      'project.deploy',
      { projectId: shop.id, buildId: build.id, environment: 'production' },
      member
    )
    const done = engine.drain()
    const web = await nextJob(token)
    assert.equal(web.kind, 'container.run')
    assert.equal(web.args.network, 'rootadmin')
    assert.include((web.args.env as Record<string, string>).ANALYTICS_DATABASE_URL, 'ra-addon-')
    await reply(token, web.id)
    await done
    await operation.refresh()
    assert.equal(operation.status, 'succeeded', operation.error ?? '')

    // Another server's project cannot be linked.
    const other = await enrolled('db-2')
    const far = await project(other.serverId, 'far')
    const refused = await run('addon.link', { addonId: addon.id, projectId: far.id }, member)
    assert.equal(refused.operation.status, 'failed')
    assert.include(refused.operation.error!, 'same server')
  })

  test('deleting needs an admin, no links, and keeps data unless asked', async ({ assert }) => {
    const { serverId, token } = await enrolled()
    const { member, admin } = await users()
    const { addon } = await createAddon(token, serverId, member, { kind: 's3', name: 'Files' })
    const shop = await project(serverId)
    await run('addon.link', { addonId: addon.id, projectId: shop.id }, member)

    await assert.rejects(() => engine.request('addon.delete', { addonId: addon.id }, member))
    const blocked = await run('addon.delete', { addonId: addon.id }, admin)
    assert.equal(blocked.operation.status, 'failed')
    assert.include(blocked.operation.error!, 'Disconnect it from 1 project')

    await run('addon.unlink', { addonId: addon.id, projectId: shop.id }, member)
    const deleted = await run('addon.delete', { addonId: addon.id, deleteData: true }, admin, token)
    assert.equal(deleted.operation.status, 'succeeded', deleted.operation.error ?? '')
    assert.equal(deleted.jobs[0].kind, 'addon.remove')
    assert.deepEqual(deleted.jobs[0].args, { name: 'ra-addon-files', deleteData: true })
    assert.isNull(await Addon.find(addon.id))
  })

  test('S3 storage gets a key pair, a bucket and S3_* variables', async ({ assert }) => {
    const { serverId, token } = await enrolled()
    const { member } = await users()
    const { addon, job } = await createAddon(token, serverId, member, { kind: 's3', name: 'Media' })
    assert.match(String(job.args.accessKey), /^GK[0-9a-f]{24}$/)
    assert.match(String(job.args.secretKey), /^[0-9a-f]{64}$/)
    assert.match(String(job.args.rpcSecret), /^[0-9a-f]{64}$/)
    assert.equal(job.args.database, 'media')
    const vars = connectionEnv(addon, 'ASSETS')
    assert.deepEqual(Object.keys(vars).sort(), [
      'ASSETS_S3_ACCESS_KEY_ID',
      'ASSETS_S3_BUCKET',
      'ASSETS_S3_ENDPOINT',
      'ASSETS_S3_REGION',
      'ASSETS_S3_SECRET_ACCESS_KEY',
    ])
    assert.equal(vars.ASSETS_S3_ENDPOINT, 'http://ra-addon-media:3900')
  })
})
