import env from '#start/env'
import { createGunzip } from 'node:zlib'
import { once } from 'node:events'
import { createServer, type IncomingMessage } from 'node:http'
import { createHash, randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { buffer } from 'node:stream/consumers'
import { test } from '@japa/runner'
import testUtils from '@adonisjs/core/services/test_utils'
import db from '@adonisjs/lucid/services/db'
import User from '#models/user'
import Backup from '#models/backup'
import BackupSchedule from '#models/backup_schedule'
import BackupTarget from '#models/backup_target'
import engine from '#services/operation_engine'
import scheduler from '#services/scheduler'
import { actorFromUser } from '#services/actor'
import { panelBackupDir } from '#services/panel_backup'
import { DAMAGED, RabDecrypt, RabEncrypt } from '#services/rab'
import '#app/operations/index'

type Actor = ReturnType<typeof actorFromUser>

async function run(name: string, input: Record<string, unknown>, actor: Actor) {
  const { operation } = await engine.request(name, input, actor)
  await engine.drain()
  await operation.refresh()
  return operation
}

let n = 0
async function user(role: string) {
  const u = await User.create({
    email: `p${++n}@example.com`,
    password: 'a-long-passphrase-xxxxxxxxxxxxxxxxxxxxxxx',
    role,
    kind: 'human',
  })
  return actorFromUser(u, 'ui')
}

const encrypt = (data: Buffer, key: Buffer) =>
  buffer(Readable.from([data]).pipe(new RabEncrypt(key)))
const decrypt = (data: Buffer, key: Buffer) =>
  buffer(Readable.from([data]).pipe(new RabDecrypt(key)))

async function unpack(file: Buffer, key: Buffer) {
  return buffer(Readable.from([file]).pipe(new RabDecrypt(key)).pipe(createGunzip()))
}

/** Panel self-backups copy the SQLite file; on Postgres they refuse (pg_dump's job). */
const onPostgres = env.get('DB_CONNECTION') === 'pg'

test.group('RAB1 encryption', () => {
  test('round trips any size and rejects damage', async ({ assert }) => {
    const key = randomBytes(32)
    for (const size of [0, 1, 65536, 65537, 200_000]) {
      const data = randomBytes(size)
      const enc = await encrypt(data, key)
      assert.equal(enc.subarray(0, 4).toString(), 'RAB1')
      const back = await decrypt(enc, key)
      assert.isTrue(back.equals(data), `size ${size}`)
    }
    const enc = await encrypt(randomBytes(100_000), key)
    const flipped = Buffer.from(enc)
    flipped[flipped.length - 5] ^= 1
    await assert.rejects(() => decrypt(flipped, key), DAMAGED)
    await assert.rejects(() => decrypt(enc.subarray(0, enc.length - 1), key), DAMAGED)
    // Dropping the last chunk entirely (cut at a chunk boundary) is caught.
    await assert.rejects(() => decrypt(enc.subarray(0, 20 + 4 + 65536 + 16), key), DAMAGED)
    await assert.rejects(() => decrypt(Buffer.concat([enc, Buffer.from('x')]), key), DAMAGED)
    await assert.rejects(() => decrypt(enc, randomBytes(32)), DAMAGED)
  })
})

test.group('Panel backups', (group) => {
  // VACUUM INTO cannot run inside the global test transaction.
  group.each.setup(() => testUtils.db().truncate())

  test('back up the panel to the local disk, keep the newest, refuse online restore', async ({
    assert,
  }) => {
    const admin = await user('admin')
    const member = await user('member')
    const set = await run('backup.target.set', { name: 'Panel disk', kind: 'local' }, admin)
    const target = await BackupTarget.findOrFail(JSON.parse(set.result!).targetId)
    const key = Buffer.from(target.revealEncryptionKey(), 'base64')

    await assert.rejects(
      () => engine.request('backup.panel.run', { targetId: target.id }, member),
      /admin role/
    )
    const op = await run('backup.panel.run', { targetId: target.id }, admin)
    assert.equal(op.status, 'succeeded', op.error ?? '')
    const backup = await Backup.findOrFail(JSON.parse(op.result!).backupId)
    assert.equal(backup.addonKind, 'panel')
    assert.isNull(backup.serverId)
    assert.match(backup.object, /^rootadmin-panel\/\d{8}t\d{6}z-[0-9a-f-]{36}\.rab$/)
    const file = join(panelBackupDir(), backup.object)
    const plain = await unpack(await readFile(file), key)
    assert.equal(plain.subarray(0, 15).toString(), 'SQLite format 3')
    assert.equal(Number(backup.dumpBytes), plain.length)
    const stored = await readFile(file)
    assert.equal(backup.sha256, createHash('sha256').update(stored).digest('hex'))

    const restore = await run('backup.restore', { backupId: backup.id }, admin)
    assert.equal(restore.status, 'failed')
    assert.include(restore.error ?? '', 'backup:decrypt')

    // Schedule: the scheduler starts a panel backup and keeps the newest one.
    const sched = await run(
      'backup.panel.schedule.set',
      { targetId: target.id, schedule: '* * * * *', keep: 1 },
      admin
    )
    assert.equal(sched.status, 'succeeded', sched.error ?? '')
    const again = await run(
      'backup.panel.schedule.set',
      { targetId: target.id, schedule: '0 3 * * *', keep: 1 },
      admin
    )
    assert.equal(again.status, 'succeeded')
    assert.lengthOf(await BackupSchedule.query().whereNull('addon_id'), 1)
    await BackupSchedule.query().whereNull('addon_id').update({ schedule: '* * * * *' })
    for (let i = 0; i < 2; i++) {
      const minute = new Date(Date.UTC(2026, 11, 12, 10, i))
      await scheduler.backups(minute, minute.toISOString())
      await engine.drain()
    }
    const scheduled = await Backup.query().where('trigger', 'schedule').orderBy('status')
    assert.deepEqual(
      scheduled.map((b) => b.status),
      ['deleted', 'succeeded']
    )
    assert.isFalse(existsSync(join(panelBackupDir(), scheduled[0].object)))
    assert.isTrue(existsSync(file), 'manual backups are not pruned')

    const panelSchedule = await BackupSchedule.query().firstOrFail()
    const removeWrong = await run('backup.schedule.remove', { scheduleId: panelSchedule.id }, admin)
    assert.equal(removeWrong.status, 'failed')
    const remove = await run('backup.panel.schedule.remove', {}, admin)
    assert.equal(remove.status, 'succeeded')
    assert.lengthOf(await BackupSchedule.all(), 0)

    const del = await run('backup.delete', { backupId: backup.id }, admin)
    assert.equal(del.status, 'succeeded', del.error ?? '')
    assert.isFalse(existsSync(file))
  }).skip(
    onPostgres,
    'panel self-backups cover the built-in SQLite database; use pg_dump for Postgres'
  )

  test('panel backups upload to S3 with a signed PUT', async ({ assert }) => {
    const puts: { url: string; auth: string; sha: string; body: Buffer; len: string }[] = []
    const deletes: string[] = []
    const server = createServer(async (req: IncomingMessage, res) => {
      const body = await buffer(req)
      if (req.method === 'PUT') {
        puts.push({
          url: req.url!,
          auth: String(req.headers.authorization),
          sha: String(req.headers['x-amz-content-sha256']),
          len: String(req.headers['content-length']),
          body,
        })
      } else if (req.method === 'DELETE') deletes.push(req.url!)
      res.statusCode = req.method === 'DELETE' ? 204 : 200
      res.end()
    })
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    server.unref()
    const port = (server.address() as { port: number }).port
    try {
      const admin = await user('owner')
      const set = await run(
        'backup.target.set',
        {
          name: 'Garage',
          kind: 's3',
          endpoint: `http://127.0.0.1:${port}`,
          region: 'garage',
          bucket: 'panel-backups',
          prefix: 'rootadmin/',
          accessKey: 'GKTEST',
          secretKey: 'secret-key',
        },
        admin
      )
      assert.equal(set.status, 'succeeded', set.error ?? '')
      const target = await BackupTarget.findOrFail(JSON.parse(set.result!).targetId)
      const op = await run('backup.panel.run', { targetId: target.id }, admin)
      assert.equal(op.status, 'succeeded', op.error ?? '')
      const backup = await Backup.findOrFail(JSON.parse(op.result!).backupId)
      assert.lengthOf(puts, 1)
      assert.equal(puts[0].url, `/panel-backups/rootadmin/${backup.object}`)
      assert.match(
        puts[0].auth,
        /^AWS4-HMAC-SHA256 Credential=GKTEST\/\d{8}\/garage\/s3\/aws4_request, SignedHeaders=content-length;host;x-amz-content-sha256;x-amz-date, Signature=[0-9a-f]{64}$/
      )
      assert.equal(puts[0].sha, backup.sha256)
      assert.equal(puts[0].len, String(puts[0].body.length))
      const plain = await unpack(puts[0].body, Buffer.from(target.revealEncryptionKey(), 'base64'))
      assert.equal(plain.subarray(0, 15).toString(), 'SQLite format 3')
      // The work folder is cleaned up.
      const left = await db.from('backups').where('status', 'running').count('* as c')
      assert.equal(Number(left[0].c), 0)

      await run('backup.delete', { backupId: backup.id }, admin)
      assert.deepEqual(deletes, [`/panel-backups/rootadmin/${backup.object}`])
    } finally {
      server.close()
    }
  }).skip(
    onPostgres,
    'panel self-backups cover the built-in SQLite database; use pg_dump for Postgres'
  )
})

test.group('Panel backups on Postgres', () => {
  test("refuse, pointing at the database's own tools", async ({ assert }) => {
    const { runPanelBackup } = await import('#services/panel_backup')
    const err = await runPanelBackup({} as any, { trigger: 'manual' } as any).catch((e: Error) => e)
    assert.instanceOf(err, Error)
    assert.include((err as Error).message, 'pg_dump')
  }).skip(!onPostgres, 'only meaningful with DB_CONNECTION=pg')
})
