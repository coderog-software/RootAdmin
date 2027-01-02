import { randomUUID } from 'node:crypto'
import { DateTime } from 'luxon'
import { test } from '@japa/runner'
import testUtils from '@adonisjs/core/services/test_utils'
import Backup from '#models/backup'
import BackupTarget from '#models/backup_target'
import Build from '#models/build'
import Deployment from '#models/deployment'
import Operation from '#models/operation'
import Project from '#models/project'
import Server from '#models/server'
import UptimeCheck from '#models/uptime_check'
import User from '#models/user'
import { PASSWORD, pageFrom, signIn } from '#tests/helpers/session'

let n = 0
const user = (role: string) =>
  User.create({ email: `ov${++n}@example.com`, password: PASSWORD, role, kind: 'human' })

async function overview(role: string): Promise<Record<string, any> & { texts: string[] }> {
  const go = await signIn(await user(role))
  const res = await go('GET', '/overview', undefined, { Accept: 'text/html' })
  const page = pageFrom(res.body)
  return {
    ...page.props,
    texts: page.props.attention.map((a: { text: string }) => a.text),
  }
}

const server = (name: string, seen: DateTime | null, metrics: object = {}) =>
  Server.create({
    name,
    enrolledAt: seen && DateTime.now(),
    lastSeenAt: seen,
    metrics: JSON.stringify(metrics),
  })

const project = (name: string, serverId: string) =>
  Project.create({
    name,
    slug: name.toLowerCase(),
    repoUrl: 'https://github.com/acme/web.git',
    branch: 'main',
    rootDir: '',
    serverId,
    webhookSecret: 'x',
  })

const build = (projectId: string, number: number, status: string) =>
  Build.create({
    projectId,
    number,
    status,
    trigger: 'manual',
    branch: 'main',
    error: 'npm failed',
  })

const deployment = (b: Build, serverId: string, number: number, status: string) =>
  Deployment.create({
    projectId: b.projectId,
    buildId: b.id,
    serverId,
    number,
    status,
    environment: 'production',
    branch: 'main',
    container: `c-${number}`,
    port: 20000 + number,
  })

const operation = (status: string, actorKind = 'human') =>
  Operation.create({
    name: 'system.health',
    version: 1,
    status,
    risk: 'low',
    input: '{}',
    inputHash: 'x',
    actorKind,
    actorName: 'Someone',
    via: 'ui',
    requiresApproval: status === 'awaiting_approval',
    attempts: 0,
    maxAttempts: 1,
  })

test.group('Overview', (group) => {
  group.each.setup(() => testUtils.db().withGlobalTransaction())

  test('a new install has no numbers and no problems', async ({ assert }) => {
    const page = await overview('viewer')
    assert.deepEqual(page.stats, {
      servers: 0,
      serversOnline: 0,
      projects: 0,
      projectsLive: 0,
      checks: 0,
      checksUp: 0,
      checksDown: 0,
      deploymentsWeek: 0,
    })
    assert.isEmpty(page.attention)
    assert.isEmpty(page.activity)
  })

  test('counts what runs and lists what needs attention', async ({ assert }) => {
    const now = DateTime.now()
    const web = await server('web-1', now, { diskTotalGb: 100, diskFreeGb: 4 })
    await server('web-2', now.minus({ hours: 1 }))
    await server('web-3', null)
    const shop = await project('Shop', web.id)
    const blog = await project('Blog', web.id)
    // Shop runs its first deployment; the second one failed.
    const good = await build(shop.id, 1, 'succeeded')
    await deployment(good, web.id, 1, 'active')
    await deployment(good, web.id, 2, 'failed')
    await build(blog.id, 1, 'failed')
    for (const [name, status] of [
      ['Shop', 'up'],
      ['Blog', 'down'],
    ]) {
      await UptimeCheck.create({
        name,
        url: 'https://example.com',
        intervalSeconds: 60,
        enabled: true,
        status,
        failures: 0,
      })
    }
    await operation('needs_recovery')
    await operation('succeeded', 'system')

    const page = await overview('member')
    assert.containsSubset(page.stats, {
      servers: 2,
      serversOnline: 1,
      projects: 2,
      projectsLive: 1,
      checks: 2,
      checksUp: 1,
      checksDown: 1,
      deploymentsWeek: 2,
    })
    assert.lengthOf(page.texts, 6)
    assert.includeMembers(page.texts, [
      'web-2 is offline',
      'Blog is down',
      'The last deployment of Shop failed',
      'The last build of Blog failed',
      'The disk of web-1 is almost full',
    ])
    assert.isTrue(page.texts.some((t) => t.endsWith('stopped halfway')))
    assert.lengthOf(page.servers, 3)
    assert.equal(page.deployments[0].projectName, 'Shop')
    // The panel's own scheduled work is left out.
    assert.lengthOf(page.activity, 1)
  })

  test('a failure is gone once a newer try worked', async ({ assert }) => {
    const web = await server('web-1', DateTime.now())
    const shop = await project('Shop', web.id)
    await build(shop.id, 1, 'failed')
    const good = await build(shop.id, 2, 'succeeded')
    await deployment(good, web.id, 1, 'failed')
    await deployment(good, web.id, 2, 'active')
    const target = await BackupTarget.create({
      name: 'Local',
      kind: 'local',
      encryptionKey: 'x',
    })
    const backup = (addonName: string, status: string, minutesAgo: number) =>
      Backup.create({
        addonKind: 'postgres',
        addonName,
        targetId: target.id,
        object: randomUUID(),
        status,
        trigger: 'manual',
        createdAt: DateTime.now().minus({ minutes: minutesAgo }),
      })
    await backup('Orders', 'failed', 10)
    await backup('Orders', 'succeeded', 5)
    await backup('Users', 'succeeded', 10)
    await backup('Users', 'failed', 5)
    const page = await overview('member')
    assert.deepEqual(page.texts, ['The last backup of Users failed'])
  })

  test('only admins are told about requests waiting for approval', async ({ assert }) => {
    await operation('awaiting_approval')
    const member = await overview('member')
    assert.isEmpty(member.texts)
    const admin = await overview('admin')
    assert.deepEqual(admin.texts, ['1 request is waiting for approval'])
  })

  test('a long list of problems is cut', async ({ assert }) => {
    for (let i = 0; i < 10; i++) await server(`s-${i}`, DateTime.now().minus({ hours: 1 }))
    const page = await overview('viewer')
    assert.lengthOf(page.attention, 8)
    assert.equal(page.moreAttention, 2)
  })
})
