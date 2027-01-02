import { test } from '@japa/runner'
import { DateTime } from 'luxon'
import testUtils from '@adonisjs/core/services/test_utils'
import db from '@adonisjs/lucid/services/db'
import env from '#start/env'
import User from '#models/user'
import Server from '#models/server'
import Addon from '#models/addon'
import Backup from '#models/backup'
import BackupTarget from '#models/backup_target'
import engine from '#services/operation_engine'
import scheduler from '#services/scheduler'
import { actorFromUser } from '#services/actor'
import { checkEndpoint } from '#services/backups'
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
type Actor = ReturnType<typeof actorFromUser>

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
    if (body.jobs?.length) return body.jobs[0]
  }
  throw new Error('no job arrived')
}

type Answer = { ok: true; output?: unknown } | { ok: false; error: string }

/** Request an operation and answer each agent job it sends with the next answer. */
async function run(
  name: string,
  input: Record<string, unknown>,
  actor: Actor,
  token?: string,
  answers: Answer[] = []
) {
  const { operation } = await engine.request(name, input, actor)
  const done = engine.drain()
  const jobs: AgentJob[] = []
  for (const answer of answers) {
    const job = await nextJob(token!)
    jobs.push(job)
    await agentApi(`/jobs/${job.id}`, token!, { method: 'POST', body: JSON.stringify(answer) })
  }
  await done
  await operation.refresh()
  return { operation, jobs }
}

let n = 0
async function user(role: string, kind = 'human') {
  const u = await User.create({
    email: kind === 'agent' ? `bot${++n}@agents.rootadmin.invalid` : `u${++n}@example.com`,
    password: 'a-long-passphrase-xxxxxxxxxxxxxxxxxxxxxxx',
    role,
    kind,
  })
  return actorFromUser(u, 'ui')
}

async function addon(serverId: string, kind = 'postgres', slug = 'shop-db') {
  const a = new Addon()
  a.merge({
    serverId,
    name: slug,
    slug,
    kind,
    version: '18',
    container: `ra-addon-${slug}`,
    port: 5432,
    username: 'app',
    database: 'shop',
    status: 'running',
  })
  a.setSecrets({ password: 'x'.repeat(24) })
  await a.save()
  return a
}

const created = (output: Partial<{ sizeBytes: number; dumpBytes: number; sha256: string }> = {}) =>
  ({
    ok: true,
    output: { sizeBytes: 1234, dumpBytes: 5000, sha256: 'a'.repeat(64), ...output },
  }) as Answer

async function s3Target(admin: Actor) {
  const { operation } = await run(
    'backup.target.set',
    {
      name: 'Offsite',
      kind: 's3',
      endpoint: 'https://s3.example.com/',
      bucket: 'my-backups',
      prefix: 'rootadmin/',
      accessKey: 'AKIDEXAMPLE',
      secretKey: 'super-secret-key',
    },
    admin
  )
  if (operation.status !== 'succeeded') throw new Error(operation.error ?? '')
  return BackupTarget.findOrFail(JSON.parse(operation.result!).targetId)
}

test.group('Backups', (group) => {
  group.each.setup(() => testUtils.db().withGlobalTransaction())

  test('targets are checked and their secrets and keys stored encrypted', async ({ assert }) => {
    const admin = await user('admin')
    const member = await user('member')
    const target = await s3Target(admin)
    assert.equal(target.endpoint, 'https://s3.example.com')
    assert.equal(target.region, 'auto')
    const raw = await db.from('backup_targets').where('id', target.id).first()
    assert.notInclude(raw.secret, 'super-secret-key')
    assert.lengthOf(Buffer.from(target.revealEncryptionKey(), 'base64'), 32)
    assert.notInclude(raw.encryption_key, target.revealEncryptionKey())

    await assert.rejects(
      () => engine.request('backup.target.set', { name: 'Mine', kind: 'local' }, member),
      /admin role/
    )

    assert.deepEqual(checkEndpoint('http://s3.example.com'), {
      error: 'Endpoint must use https (http only for a private IP address)',
    })
    assert.equal(checkEndpoint('http://172.18.0.4:3900'), 'http://172.18.0.4:3900')
    assert.property(checkEndpoint('https://user:pw@s3.example.com'), 'error')
    assert.property(checkEndpoint('ftp://s3.example.com'), 'error')
    const missing = await run('backup.target.set', { name: 'S3', kind: 's3' }, admin)
    assert.equal(missing.operation.status, 'failed')
  })

  test('backing up sends the key and target to the agent and records the result', async ({
    assert,
  }) => {
    const admin = await user('admin')
    const member = await user('member')
    const { serverId, token } = await enrolled()
    const db1 = await addon(serverId)
    const target = await s3Target(admin)

    const { operation, jobs } = await run(
      'backup.run',
      { addonId: db1.id, targetId: target.id },
      member,
      token,
      [created()]
    )
    assert.equal(operation.status, 'succeeded', operation.error ?? '')
    const args = jobs[0].args
    assert.equal(jobs[0].kind, 'backup.create')
    assert.equal(args.addon, 'ra-addon-shop-db')
    assert.equal(args.kind, 'postgres')
    assert.equal(args.key, target.revealEncryptionKey())
    assert.deepEqual(args.target, {
      kind: 's3',
      prefix: 'rootadmin/',
      s3: {
        endpoint: 'https://s3.example.com',
        region: 'auto',
        bucket: 'my-backups',
        accessKey: 'AKIDEXAMPLE',
        secretKey: 'super-secret-key',
      },
    })
    assert.match(args.object, /^shop-db\/\d{8}t\d{6}z-[0-9a-f-]{36}\.rab$/)
    // Secrets never sit in the job table in clear text.
    const stored = await db.from('server_jobs').where('id', jobs[0].id).first()
    assert.notInclude(stored.args, 'super-secret-key')

    const backup = await Backup.findOrFail(JSON.parse(operation.result!).backupId)
    assert.equal(backup.status, 'succeeded')
    assert.equal(Number(backup.sizeBytes), 1234)
    assert.equal(backup.trigger, 'manual')

    const failed = await run(
      'backup.run',
      { addonId: db1.id, targetId: target.id },
      member,
      token,
      [{ ok: false, error: 'pg_dump: connection refused' }]
    )
    assert.equal(failed.operation.status, 'failed')
    const last = await Backup.query()
      .orderBy('created_at', 'desc')
      .where('status', 'failed')
      .firstOrFail()
    assert.include(last.error!, 'connection refused')

    // A stopped add-on cannot be backed up.
    const stopped = await addon(serverId, 'postgres', 'old-db')
    stopped.status = 'stopped'
    await stopped.save()
    const refused = await run('backup.run', { addonId: stopped.id, targetId: target.id }, member)
    assert.include(refused.operation.error!, 'not running')
  })

  test('schedules run once per minute and keep only the newest backups', async ({ assert }) => {
    const admin = await user('admin')
    const { serverId, token } = await enrolled()
    const db1 = await addon(serverId)
    const target = await s3Target(admin)
    const set = await run(
      'backup.schedule.set',
      { addonId: db1.id, targetId: target.id, schedule: '0 3 * * *', keep: 2 },
      admin
    )
    assert.equal(set.operation.status, 'succeeded')
    const bad = await run(
      'backup.schedule.set',
      { addonId: db1.id, targetId: target.id, schedule: 'every day', keep: 2 },
      admin
    )
    assert.include(bad.operation.error!, 'Invalid schedule')
    const { scheduleId } = JSON.parse(set.operation.result!)

    assert.equal(await scheduler.tick(new Date('2026-12-12T02:59:30Z')), 0)
    const at = new Date('2026-12-12T03:00:10Z')
    assert.equal(await scheduler.tick(at), 1)
    assert.equal(await scheduler.tick(at), 0, 'same minute must not run twice')
    const first = engine.drain()
    const job = await nextJob(token)
    assert.equal(job.kind, 'backup.create')
    await agentApi(`/jobs/${job.id}`, token, { method: 'POST', body: JSON.stringify(created()) })
    await first

    // Two more scheduled backups: the oldest is deleted after the third succeeds.
    await run('backup.run', { addonId: db1.id, targetId: target.id, scheduleId }, admin, token, [
      created(),
    ])
    const third = await run(
      'backup.run',
      { addonId: db1.id, targetId: target.id, scheduleId },
      admin,
      token,
      [created(), { ok: true, output: { deleted: true } }]
    )
    assert.equal(third.jobs[1].kind, 'backup.delete')
    assert.notProperty(third.jobs[1].args, 'key')
    assert.equal(JSON.parse(third.operation.result!).oldBackupsDeleted, 1)
    const all = await Backup.query().orderBy('created_at', 'asc')
    const statuses = all.map((b) => b.status).sort()
    assert.deepEqual(statuses, ['deleted', 'succeeded', 'succeeded'])
  })

  test('restores need an admin, and AI agents need approval', async ({ assert }) => {
    const admin = await user('admin')
    const member = await user('member')
    const agent = await user('member', 'agent')
    const { serverId, token } = await enrolled()
    const db1 = await addon(serverId)
    const target = await s3Target(admin)
    const { operation } = await run(
      'backup.run',
      { addonId: db1.id, targetId: target.id },
      admin,
      token,
      [created()]
    )
    const { backupId } = JSON.parse(operation.result!)

    await assert.rejects(() => engine.request('backup.restore', { backupId }, member), /admin role/)
    // AI agents are capped below admin, so they can never restore on their own.
    await assert.rejects(() => engine.request('backup.restore', { backupId }, agent), /admin role/)

    const restored = await run('backup.restore', { backupId }, admin, token, [
      { ok: true, output: { restored: true } },
    ])
    assert.equal(restored.operation.status, 'succeeded', restored.operation.error ?? '')
    assert.equal(restored.jobs[0].kind, 'backup.restore')
    assert.equal(restored.jobs[0].args.key, target.revealEncryptionKey())
    assert.equal(restored.jobs[0].args.addon, 'ra-addon-shop-db')

    // A local backup lives on its server: it cannot be restored into another server.
    const local = await run('backup.target.set', { name: 'Disk', kind: 'local' }, admin)
    const localId = JSON.parse(local.operation.result!).targetId
    const onDisk = await run('backup.run', { addonId: db1.id, targetId: localId }, admin, token, [
      created(),
    ])
    const other = await enrolled('db-2')
    const elsewhere = await addon(other.serverId, 'postgres', 'copy-db')
    const cross = await run(
      'backup.restore',
      { backupId: JSON.parse(onDisk.operation.result!).backupId, addonId: elsewhere.id },
      admin
    )
    assert.include(cross.operation.error!, 'another server')
  })

  test('deleting a backup removes its file', async ({ assert }) => {
    const admin = await user('admin')
    const { serverId, token } = await enrolled()
    const db1 = await addon(serverId)
    const target = await s3Target(admin)
    const { operation } = await run(
      'backup.run',
      { addonId: db1.id, targetId: target.id },
      admin,
      token,
      [created()]
    )
    const { backupId } = JSON.parse(operation.result!)
    const del = await run('backup.delete', { backupId }, admin, token, [
      { ok: true, output: { deleted: true } },
    ])
    assert.equal(del.operation.status, 'succeeded')
    assert.equal(del.jobs[0].kind, 'backup.delete')
    const gone = await Backup.findOrFail(backupId)
    assert.equal(gone.status, 'deleted')
  })
})

test.group('Backups of storage add-ons', (group) => {
  group.each.setup(() => testUtils.db().withGlobalTransaction())

  test("send the bucket's own keys so the agent can read it", async ({ assert }) => {
    const admin = await user('admin')
    const { serverId, token } = await enrolled('st-1')
    const media = await addon(serverId, 's3', 'media')
    media.merge({ database: 'media', port: 3900 })
    media.setSecrets({ accessKey: 'GKmedia123', secretKey: 'media-secret-xyz' })
    await media.save()
    const target = await s3Target(admin)
    const { operation, jobs } = await run(
      'backup.run',
      { addonId: media.id, targetId: target.id },
      admin,
      token,
      [created()]
    )
    assert.equal(operation.status, 'succeeded', operation.error ?? '')
    assert.equal(jobs[0].args.kind, 's3')
    assert.deepEqual(jobs[0].args.source, {
      region: 'garage',
      bucket: 'media',
      accessKey: 'GKmedia123',
      secretKey: 'media-secret-xyz',
    })
    const stored = await db.from('server_jobs').where('id', jobs[0].id).first()
    assert.notInclude(stored.args, 'media-secret-xyz')
  })
})
