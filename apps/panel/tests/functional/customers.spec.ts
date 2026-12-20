import { test } from '@japa/runner'
import { DateTime } from 'luxon'
import testUtils from '@adonisjs/core/services/test_utils'
import env from '#start/env'
import User from '#models/user'
import Server from '#models/server'
import Project from '#models/project'
import Build from '#models/build'
import Deployment from '#models/deployment'
import Process from '#models/process'
import Customer from '#models/customer'
import Addon from '#models/addon'
import engine from '#services/operation_engine'
import { actorFromUser } from '#services/actor'
import { usageOf } from '#services/customer_limits'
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

async function setup() {
  const server = new Server()
  server.merge({
    name: 'web-1',
    enrolledAt: DateTime.now(),
    lastSeenAt: DateTime.now(),
    facts: JSON.stringify({ accessLog: true, wake: true }),
  })
  await server.save()
  const token = server.issueAgentToken()
  await server.save()
  const admin = await User.create({
    email: 'admin@example.com',
    password: 'a-long-passphrase',
    role: 'admin',
  })
  const member = await User.create({
    email: 'dev@example.com',
    password: 'a-long-passphrase',
    role: 'member',
  })
  return {
    server,
    token,
    actor: actorFromUser(admin, 'ui'),
    memberActor: actorFromUser(member, 'ui'),
  }
}

async function run(
  name: string,
  input: Record<string, unknown>,
  actor: any,
  token?: string,
  kinds: string[] = []
) {
  const { operation } = await engine.request(name, input, actor).catch((e) => {
    throw new Error(`${name}: ${JSON.stringify(e.messages ?? e.message)}`)
  })
  const draining = engine.drain()
  const jobs = token ? await answer(token, kinds) : []
  await draining
  await operation.refresh()
  return {
    operation,
    jobs,
    result: (operation.result ? JSON.parse(operation.result) : null) as any,
  }
}

async function starter(actor: any, limits: Record<string, number | null> = {}) {
  const pkg = await run(
    'package.set',
    {
      name: 'Starter',
      maxProjects: 2,
      maxCopies: 3,
      maxMemoryMb: 1024,
      maxAddons: 1,
      copyMemoryMb: 256,
      copyCpus: 0.5,
      ...limits,
    },
    actor
  )
  if (pkg.operation.status !== 'succeeded') throw new Error(pkg.operation.error!)
  const c = await run(
    'customer.set',
    { name: 'Acme', packageId: pkg.result.packageId, externalRef: 'whmcs-42' },
    actor
  )
  if (c.operation.status !== 'succeeded') throw new Error(c.operation.error!)
  return { packageId: pkg.result.packageId as string, customerId: c.result.customerId as string }
}

const project = (serverId: string, customerId: string | null, name = 'Shop') => ({
  name,
  repoUrl: `https://github.com/acme/${name.toLowerCase()}.git`,
  branch: 'main',
  serverId,
  ...(customerId ? { customerId } : {}),
})

test.group('Hosting customers (M17)', (group) => {
  group.each.setup(() => testUtils.db().withGlobalTransaction())

  test('a package limits projects, copies and memory, and new projects get its limits', async ({
    assert,
  }) => {
    const { server, actor } = await setup()
    const { customerId } = await starter(actor)

    const one = await run('project.create', project(server.id, customerId, 'One'), actor)
    assert.equal(one.operation.status, 'succeeded')
    const p1 = await Project.findOrFail(one.result.projectId)
    assert.equal(p1.customerId, customerId)
    assert.equal(p1.memoryMb, 256)
    assert.equal(Number(p1.cpus), 0.5)

    await run('project.create', project(server.id, customerId, 'Two'), actor)
    const three = await run('project.create', project(server.id, customerId, 'Three'), actor)
    assert.equal(three.operation.status, 'failed')
    assert.include(three.operation.error!, '3 projects (package allows 2)')

    // 2 projects x 256 MB; scaling one to 3 copies = 4 copies (over 3) and 1024 MB.
    const scale = await run('project.scale', { projectId: p1.id, replicas: 3 }, actor)
    assert.equal(scale.operation.status, 'failed')
    assert.include(scale.operation.error!, 'production copies (package allows 3)')
    await p1.refresh()
    assert.equal(p1.replicas, 1)

    const bigger = await run('project.configure', { projectId: p1.id, memoryMb: 2048 }, actor)
    assert.equal(bigger.operation.status, 'failed')
    assert.include(bigger.operation.error!, 'MB of memory (package allows 1024)')

    const unlimited = await run('project.configure', { projectId: p1.id, memoryMb: null }, actor)
    assert.equal(unlimited.operation.status, 'failed')
    assert.include(unlimited.operation.error!, 'needs a memory and CPU limit')

    // A worker is one more container.
    await Process.create({
      projectId: p1.id,
      name: 'queue',
      command: '["node","q.js"]',
    })
    const customer = await Customer.findOrFail(customerId)
    const usage = await usageOf(customer)
    assert.deepInclude(usage, { projects: 2, copies: 2, memoryMb: 768, cpus: 1.5 })
  })

  test('only admins file projects under a customer, and providers stay out of quotas', async ({
    assert,
  }) => {
    const { server, actor, memberActor } = await setup()
    const { customerId } = await starter(actor)
    await assert.rejects(
      () => engine.request('project.create', project(server.id, customerId), memberActor),
      /Only admins/
    )
    const tokenActor = { ...actor, via: 'api' as const, scopes: ['projects:write'] }
    await assert.rejects(
      () => engine.request('project.create', project(server.id, customerId), tokenActor),
      /customers:write/
    )

    const own = await run('project.create', project(server.id, null, 'Internal'), memberActor)
    assert.equal(own.operation.status, 'succeeded')
    const p = await Project.findOrFail(own.result.projectId)
    assert.isNull(p.customerId)
    assert.isNull(p.memoryMb)
  })

  test('moving a project in checks the package; add-ons only link within one customer', async ({
    assert,
  }) => {
    const { server, actor } = await setup()
    const { customerId } = await starter(actor, { maxMemoryMb: 300 })
    const internal = await Project.create({
      name: 'Big',
      slug: 'big',
      repoUrl: 'https://github.com/acme/big.git',
      branch: 'main',
      serverId: server.id,
      replicas: 2,
      webhookSecret: 'x'.repeat(32),
    })
    const move = await run('project.customer.set', { projectId: internal.id, customerId }, actor)
    assert.equal(move.operation.status, 'failed')
    assert.include(move.operation.error!, 'MB of memory (package allows 300)')

    internal.replicas = 1
    await internal.save()
    const moved = await run('project.customer.set', { projectId: internal.id, customerId }, actor)
    assert.equal(moved.operation.status, 'succeeded')
    await internal.refresh()
    assert.equal(internal.customerId, customerId)
    assert.equal(internal.memoryMb, 256)

    const providerDb = await Addon.create({
      serverId: server.id,
      name: 'Provider DB',
      slug: 'provider-db',
      kind: 'postgres',
      version: '18',
      container: 'ra-addon-provider-db',
      port: 5432,
      status: 'running',
      secrets: '{}',
    } as any)
    const link = await run('addon.link', { addonId: providerDb.id, projectId: internal.id }, actor)
    assert.equal(link.operation.status, 'failed')
    assert.include(link.operation.error!, 'same hosting customer')

    const addon = await run(
      'addon.create',
      { name: 'Acme DB', kind: 'postgres', serverId: server.id, customerId, memoryMb: 128 },
      actor
    )
    assert.equal(addon.operation.status, 'failed')
    assert.include(addon.operation.error!, 'MB of memory (package allows 300)')
  })

  test('suspend stops every container and shows the suspended page; unsuspend starts them', async ({
    assert,
  }) => {
    const { server, token, actor } = await setup()
    const { customerId } = await starter(actor)
    const created = await run('project.create', { ...project(server.id, customerId) }, actor)
    const p = await Project.findOrFail(created.result.projectId)
    p.productionDomain = 'shop.example.com'
    await p.save()
    const build = await Build.create({
      projectId: p.id,
      number: 1,
      status: 'succeeded',
      trigger: 'manual',
      branch: 'main',
      framework: 'node',
      image: 'rootadmin/shop:1',
    })
    await Process.create({
      projectId: p.id,
      name: 'queue',
      command: '["node","q.js"]',
    })
    const deployed = await run(
      'project.deploy',
      { projectId: p.id, buildId: build.id, environment: 'production' },
      actor,
      token,
      ['container.run', 'container.run', 'edge.apply']
    )
    assert.equal(deployed.operation.status, 'succeeded')
    // The customer's copies and workers share one slice capped by the package (M19).
    const tenant = { id: customerId.replaceAll('-', '').slice(0, 16), memoryMb: 1024, cpus: 0 }
    assert.deepEqual(deployed.jobs[0].args.tenant, tenant)
    assert.deepEqual(deployed.jobs[1].args.tenant, tenant)

    const suspended = await run(
      'customer.suspend',
      { customerId, reason: 'Invoice overdue' },
      actor,
      token,
      ['edge.apply', 'container.remove', 'container.remove', 'edge.apply']
    )
    assert.equal(suspended.operation.status, 'succeeded', suspended.operation.error ?? '')
    const route = suspended.jobs[0].args.routes[0]
    assert.equal(route.host, 'shop.example.com')
    assert.isTrue(route.suspended)
    assert.isUndefined(route.sleeping)
    const d = await Deployment.query()
      .where('project_id', p.id)
      .where('status', 'active')
      .firstOrFail()
    assert.isNotNull(d.sleepingAt)

    // Nothing starts while suspended.
    const deploy = await run(
      'project.deploy',
      { projectId: p.id, buildId: build.id, environment: 'production' },
      actor
    )
    assert.equal(deploy.operation.status, 'failed')
    assert.include(deploy.operation.error!, 'suspended')
    const wake = await agentApi('/wake', token, {
      method: 'POST',
      body: JSON.stringify({ host: 'shop.example.com' }),
    })
    assert.equal(wake.status, 200)
    assert.deepEqual(await wake.json(), { wake: false })

    const back = await run('customer.unsuspend', { customerId }, actor, token, [
      'container.run',
      'container.run',
      'edge.apply',
      'edge.apply',
    ])
    assert.equal(back.operation.status, 'succeeded', back.operation.error ?? '')
    assert.equal(back.result.started, 1)
    assert.equal(back.jobs[1].args.name, `${d.container}-w-queue`)
    assert.isUndefined(back.jobs[2].args.routes[0].suspended)
    await d.refresh()
    assert.isNull(d.sleepingAt)
  })

  test('customers and packages cannot be removed while in use; billing refs are unique', async ({
    assert,
  }) => {
    const { server, actor } = await setup()
    const { packageId, customerId } = await starter(actor)
    const pkgGone = await run('package.remove', { packageId }, actor)
    assert.equal(pkgGone.operation.status, 'failed')
    await run('project.create', project(server.id, customerId), actor)
    const gone = await run('customer.remove', { customerId }, actor)
    assert.equal(gone.operation.status, 'failed')
    assert.include(gone.operation.error!, '1 projects')
    const twin = await run(
      'customer.set',
      { name: 'Twin', packageId, externalRef: 'whmcs-42' },
      actor
    )
    assert.equal(twin.operation.status, 'failed')
    assert.include(twin.operation.error!, 'is used by Acme')

    const list = await run('customer.list', {}, actor)
    assert.equal(list.result.customers[0].usage.projects, 1)
    assert.equal(list.result.packages[0].maxProjects, 2)
  })

  test('a customer in containers builds with Docker on a network of its own', async ({
    assert,
  }) => {
    const { server, token, actor, memberActor } = await setup()
    const { customerId } = await starter(actor)
    const created = await run('project.create', { ...project(server.id, customerId) }, actor)
    const p = await Project.findOrFail(created.result.projectId)
    p.runtime = 'native'
    await p.save()

    await assert.rejects(
      () => run('customer.isolation.set', { customerId, isolation: 'container' }, memberActor),
      /admin/
    )
    const set = await run('customer.isolation.set', { customerId, isolation: 'container' }, actor)
    assert.equal(set.operation.status, 'succeeded', set.operation.error ?? '')
    assert.deepEqual(set.result.serversWithoutDocker, ['web-1'])

    await engine.request('project.build', { projectId: p.id }, actor)
    const building = engine.drain()
    const job = await nextJob(token)
    await agentApi(`/jobs/${job.id}`, token, {
      method: 'POST',
      body: JSON.stringify({ ok: false, error: 'stop here' }),
    })
    await building
    const args = job.args
    assert.equal(args.engine, 'docker', 'containers win over the native runtime')
    assert.deepEqual(args.tenant, {
      id: customerId.replaceAll('-', '').slice(0, 16),
      memoryMb: 1024,
      cpus: 0,
      network: true,
    })

    await Addon.create({
      serverId: server.id,
      customerId,
      name: 'Acme DB',
      slug: 'acme-db',
      kind: 'postgres',
      version: '18',
      container: 'ra-addon-acme-db',
      port: 5432,
      status: 'running',
      secrets: '{}',
    } as any)
    const back = await run('customer.isolation.set', { customerId, isolation: 'native' }, actor)
    assert.equal(back.operation.status, 'failed')
    assert.include(back.operation.error!, 'has add-ons')
  })
})
