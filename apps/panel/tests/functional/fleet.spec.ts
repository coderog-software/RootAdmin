import { test } from '@japa/runner'
import { generateKeyPairSync, X509Certificate } from 'node:crypto'
import { DateTime } from 'luxon'
import testUtils from '@adonisjs/core/services/test_utils'
import env from '#start/env'
import User from '#models/user'
import Server from '#models/server'
import Project from '#models/project'
import Build from '#models/build'
import Addon from '#models/addon'
import AddonLink from '#models/addon_link'
import Deployment from '#models/deployment'
import engine from '#services/operation_engine'
import { actorFromUser } from '#services/actor'
import { settings } from '#services/settings'
import { registryState } from '#services/fleet'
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

async function enrolled(name: string, remoteIp: string) {
  const server = new Server()
  server.merge({ name, enrolledAt: DateTime.now(), lastSeenAt: DateTime.now(), remoteIp })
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

/** A scripted agent: each step takes the next job on one server and answers it. */
async function script(
  steps: { token: string; kind: string; output?: (j: AgentJob) => unknown; error?: string }[]
) {
  const seen: AgentJob[] = []
  for (const s of steps) {
    const j = await nextJob(s.token)
    if (j.kind !== s.kind) throw new Error(`expected ${s.kind}, got ${j.kind}`)
    seen.push(j)
    await agentApi(`/jobs/${j.id}`, s.token, {
      method: 'POST',
      body: JSON.stringify(
        s.error ? { ok: false, error: s.error } : { ok: true, output: s.output?.(j) ?? {} }
      ),
    })
  }
  return seen
}

/** Run one operation while the scripted agents answer its jobs. */
async function run(name: string, input: Record<string, unknown>, user: User, steps: any[]) {
  const { operation } = await engine.request(name, input, actorFromUser(user, 'ui'))
  const draining = engine.drain()
  const jobs = await script(steps)
  await draining
  await operation.refresh()
  return { operation, jobs, result: operation.result ? JSON.parse(operation.result) : null }
}

const wgKey = (n: number) => `${String.fromCharCode(65 + n).repeat(42)}A=`
const initAnswer = (n: number) => (j: AgentJob) => ({
  publicKey: wgKey(n),
  address: j.args.address.split('/')[0],
  listenPort: j.args.listenPort,
})
const p256 = () =>
  generateKeyPairSync('ec', { namedCurve: 'P-256' }).publicKey.export({
    type: 'spki',
    format: 'pem',
  }) as string

const admin = () =>
  User.create({ email: 'ops@example.com', password: 'a-long-passphrase', role: 'admin' })

async function twoServerMesh(user: User) {
  const a = await enrolled('web-1', '203.0.113.7')
  const b = await enrolled('web-2', '203.0.113.8')
  const j1 = await run('fleet.mesh.join', { serverId: a.server.id }, user, [
    { token: a.token, kind: 'mesh.init', output: initAnswer(0) },
    { token: a.token, kind: 'mesh.apply' },
  ])
  const j2 = await run(
    'fleet.mesh.join',
    { serverId: b.server.id, endpoint: '198.51.100.9:51900' },
    user,
    [
      { token: b.token, kind: 'mesh.init', output: initAnswer(1) },
      { token: a.token, kind: 'mesh.apply' },
      { token: b.token, kind: 'mesh.apply' },
    ]
  )
  return { a, b, j1, j2 }
}

test.group('Fleet: mesh, registry and projects on several servers (M16)', (group) => {
  group.each.setup(() => testUtils.db().withGlobalTransaction())
  group.each.teardown(() => settings.clearCache())

  test('servers join the mesh and every peer list matches', async ({ assert }) => {
    const user = await admin()
    const { a, b, j1, j2 } = await twoServerMesh(user)
    assert.equal(j1.operation.status, 'succeeded', j1.operation.error ?? '')
    assert.equal(j2.operation.status, 'succeeded', j2.operation.error ?? '')
    assert.deepEqual(j1.jobs[0].args, { address: '10.88.0.1/16', listenPort: 51888 })
    assert.deepEqual(j1.jobs[1].args.peers, [])
    assert.deepEqual(j2.jobs[0].args, { address: '10.88.0.2/16', listenPort: 51900 })
    assert.deepEqual(j2.jobs[1].args.peers, [
      { publicKey: wgKey(1), endpoint: '198.51.100.9:51900', address: '10.88.0.2' },
    ])
    assert.deepEqual(j2.jobs[2].args.peers, [
      { publicKey: wgKey(0), endpoint: '203.0.113.7:51888', address: '10.88.0.1' },
    ])
    await a.server.refresh()
    await b.server.refresh()
    assert.equal(a.server.meshIp, '10.88.0.1')
    assert.equal(b.server.meshEndpoint, '198.51.100.9:51900')
  })

  test('only admins join servers, and a bad agent answer is refused', async ({ assert }) => {
    const member = await User.create({
      email: 'dev@example.com',
      password: 'a-long-passphrase',
      role: 'member',
    })
    const a = await enrolled('web-1', '203.0.113.7')
    const denied = await engine
      .request('fleet.mesh.join', { serverId: a.server.id }, actorFromUser(member, 'ui'))
      .catch((error: Error) => error)
    assert.instanceOf(denied, Error)

    const user = await admin()
    const bad = await run('fleet.mesh.join', { serverId: a.server.id }, user, [
      {
        token: a.token,
        kind: 'mesh.init',
        output: () => ({ publicKey: 'x', address: '10.0.0.9' }),
      },
    ])
    assert.equal(bad.operation.status, 'failed')
    await a.server.refresh()
    assert.isNull(a.server.meshJoinedAt)
  })

  test('the registry gets a CA-signed certificate for its mesh address; every server a client certificate', async ({
    assert,
  }) => {
    const user = await admin()
    const { a, b } = await twoServerMesh(user)
    const res = await run('fleet.registry.setup', { serverId: a.server.id }, user, [
      { token: a.token, kind: 'fleet.key', output: () => ({ publicKey: p256() }) },
      { token: a.token, kind: 'registry.run', output: () => ({ host: '10.88.0.1:5443' }) },
      { token: a.token, kind: 'fleet.key', output: () => ({ publicKey: p256() }) },
      { token: a.token, kind: 'registry.trust' },
      { token: b.token, kind: 'fleet.key', output: () => ({ publicKey: p256() }) },
      { token: b.token, kind: 'registry.trust' },
    ])
    assert.equal(res.operation.status, 'succeeded', res.operation.error ?? '')
    assert.deepEqual(res.result.failed, [])
    const [serverKey, runJob, , trustA, clientKey, trustB] = res.jobs
    assert.equal(serverKey.args.name, 'registry-server')
    assert.equal(clientKey.args.name, 'registry-client')
    const ca = new X509Certificate(runJob.args.ca)
    assert.isTrue(ca.ca)
    const serverCert = new X509Certificate(runJob.args.serverCert)
    assert.isTrue(serverCert.verify(ca.publicKey))
    assert.isTrue(serverCert.checkIssued(ca))
    assert.equal(serverCert.checkIP('10.88.0.1'), '10.88.0.1')
    assert.include(serverCert.keyUsage ?? [], '1.3.6.1.5.5.7.3.1')
    for (const t of [trustA, trustB]) {
      assert.equal(t.args.host, '10.88.0.1:5443')
      const client = new X509Certificate(t.args.clientCert)
      assert.isTrue(client.verify(ca.publicKey))
      assert.include(client.keyUsage ?? [], '1.3.6.1.5.5.7.3.2')
    }
    // The CA key is kept encrypted, never in plain text.
    const st = await registryState()
    assert.equal(st?.host, '10.88.0.1:5443')
    assert.notInclude(JSON.stringify(st), 'PRIVATE KEY')

    // The registry server cannot leave while it runs the registry.
    const leave = await run('fleet.mesh.leave', { serverId: a.server.id }, user, [])
    assert.equal(leave.operation.status, 'failed')
    assert.include(leave.operation.error!, 'registry')
  }).timeout(120_000)

  test('a project spreads production copies over its servers, pulling from the registry', async ({
    assert,
  }) => {
    const user = await admin()
    const { a, b } = await twoServerMesh(user)
    const { operation } = await engine.request(
      'project.create',
      {
        name: 'Shop',
        repoUrl: 'https://github.com/acme/shop.git',
        branch: 'main',
        serverId: a.server.id,
      },
      actorFromUser(user, 'ui')
    )
    await engine.drain()
    await operation.refresh()
    const project = await Project.findOrFail(JSON.parse(operation.result!).projectId)

    // No registry yet: refused.
    const early = await run(
      'project.servers.set',
      { projectId: project.id, serverIds: [b.server.id] },
      user,
      []
    )
    assert.equal(early.operation.status, 'failed')
    assert.include(early.operation.error!, 'registry')

    await settings.set('fleet.registry', {
      caCert: 'x',
      caKey: 'x',
      serverId: a.server.id,
      host: '10.88.0.1:5443',
      setUpAt: new Date().toISOString(),
    })
    // Linked add-ons keep a project on one server.
    const addon = await Addon.create({
      name: 'db',
      slug: 'db',
      kind: 'redis',
      version: '8',
      container: 'ra-addon-db',
      port: 6379,
      secrets: '{}',
      serverId: a.server.id,
      status: 'running',
    })
    const link = await AddonLink.create({
      projectId: project.id,
      addonId: addon.id,
      prefix: 'REDIS',
    })
    const linked = await run(
      'project.servers.set',
      { projectId: project.id, serverIds: [b.server.id] },
      user,
      []
    )
    assert.equal(linked.operation.status, 'failed')
    assert.include(linked.operation.error!, 'add-ons')
    await link.delete()

    const set = await run(
      'project.servers.set',
      { projectId: project.id, serverIds: [b.server.id] },
      user,
      []
    )
    assert.equal(set.operation.status, 'succeeded', set.operation.error ?? '')
    const actor = actorFromUser(user, 'ui')

    // Other servers pull its image, so it cannot be built without Docker.
    const native = { projectId: project.id, runtime: 'native' }
    const refused = await run('project.configure', native, user, [])
    assert.equal(refused.operation.status, 'failed')
    assert.include(refused.operation.error!, 'needs Docker')
    const built = await run('project.build', { projectId: project.id }, user, [
      { token: a.token, kind: 'build.run', error: 'stop here' },
    ])
    assert.equal(built.jobs[0].args.engine, 'docker')

    await engine.request(
      'project.configure',
      { projectId: project.id, productionDomain: 'shop.example.com' },
      actor
    )
    await engine.request('project.scale', { projectId: project.id, replicas: 3 }, actor)
    await engine.drain()

    const build = await Build.create({
      projectId: project.id,
      number: 2,
      status: 'succeeded',
      trigger: 'manual',
      branch: 'main',
      framework: 'node',
      image: 'rootadmin/shop:1',
    })
    const dep = await run(
      'project.deploy',
      { projectId: project.id, buildId: build.id, environment: 'production' },
      user,
      [
        { token: a.token, kind: 'image.push' },
        { token: b.token, kind: 'image.pull' },
        { token: a.token, kind: 'container.run' },
        { token: b.token, kind: 'container.run' },
        { token: a.token, kind: 'container.run' },
        { token: a.token, kind: 'edge.apply' },
      ]
    )
    assert.equal(dep.operation.status, 'succeeded', dep.operation.error ?? '')
    const [push, pull, run1, run2, run3, edge] = dep.jobs
    assert.deepEqual(push.args, {
      image: 'rootadmin/shop:1',
      target: '10.88.0.1:5443/rootadmin/shop:1',
    })
    assert.equal(pull.args.image, '10.88.0.1:5443/rootadmin/shop:1')
    assert.equal(run1.args.image, 'rootadmin/shop:1')
    assert.notProperty(run1.args, 'bindIp')
    assert.equal(run2.args.image, '10.88.0.1:5443/rootadmin/shop:1')
    assert.equal(run2.args.bindIp, '10.88.0.2')
    assert.equal(run3.args.name, 'ra-shop-prod-1-r3')
    assert.deepEqual(edge.args.routes[0].upstreams, [
      `127.0.0.1:${run1.args.port}`,
      `10.88.0.2:${run2.args.port}`,
      `127.0.0.1:${run3.args.port}`,
    ])

    // web-2 runs a copy, so it cannot leave the mesh.
    const leave = await run('fleet.mesh.leave', { serverId: b.server.id }, user, [])
    assert.equal(leave.operation.status, 'failed')
    assert.include(leave.operation.error!, 'Shop')

    // Scaling down takes from the server with the most copies (web-1 has two); the first copy stays.
    const down = await run('project.scale', { projectId: project.id, replicas: 2 }, user, [
      { token: a.token, kind: 'edge.apply' },
      { token: a.token, kind: 'container.remove' },
    ])
    assert.equal(down.operation.status, 'succeeded', down.operation.error ?? '')
    assert.equal(down.jobs[1].args.name, 'ra-shop-prod-1-r3')
    const down2 = await run('project.scale', { projectId: project.id, replicas: 1 }, user, [
      { token: a.token, kind: 'edge.apply' },
      { token: b.token, kind: 'container.remove' },
    ])
    assert.equal(down2.operation.status, 'succeeded', down2.operation.error ?? '')
    assert.equal(down2.jobs[1].args.name, 'ra-shop-prod-1-r2')

    // Back up to two: the new copy goes to the server with fewer copies, web-2.
    const up = await run('project.scale', { projectId: project.id, replicas: 2 }, user, [
      { token: a.token, kind: 'image.push' },
      { token: b.token, kind: 'image.pull' },
      { token: b.token, kind: 'container.run' },
      { token: a.token, kind: 'edge.apply' },
    ])
    assert.equal(up.operation.status, 'succeeded', up.operation.error ?? '')
    assert.equal(up.jobs[2].args.bindIp, '10.88.0.2')
    const live = await Deployment.findByOrFail('project_id', project.id)
    assert.equal(JSON.parse(live.replicas!)[0].serverId, b.server.id)
  }).timeout(120_000)
})
