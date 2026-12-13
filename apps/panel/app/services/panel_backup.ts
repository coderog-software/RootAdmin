import { createHash, randomUUID } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import { mkdir, rename, rm, stat } from 'node:fs/promises'
import { dirname, join, relative, resolve } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { Transform } from 'node:stream'
import { createGzip } from 'node:zlib'
import app from '@adonisjs/core/services/app'
import db from '@adonisjs/lucid/services/db'
import { DateTime } from 'luxon'
import Backup from '#models/backup'
import type BackupSchedule from '#models/backup_schedule'
import type BackupTarget from '#models/backup_target'
import { emit } from '#services/alerts'
import { RabEncrypt } from '#services/rab'
import { S3Client } from '#services/s3_client'

/**
 * The panel backs up its own database (M12 part 2): a consistent SQLite
 * snapshot (VACUUM INTO), gzipped and encrypted in the RAB1 format with the
 * target's key, then stored on the target. Restoring is done offline with
 * "node ace backup:decrypt" while the panel is stopped (see docs).
 */

export const PANEL_KIND = 'panel'
export const PANEL_NAME = 'RootAdmin panel'
const PANEL_PREFIX = 'rootadmin-panel'

/** Where local panel backups live, outside the database folder's own files. */
export const panelBackupDir = () => app.tmpPath('backups')

function localPath(object: string) {
  const root = resolve(panelBackupDir())
  const p = resolve(root, object)
  if (relative(root, p).startsWith('..') || !p.endsWith('.rab')) throw new Error('Invalid object')
  return p
}

export function panelObjectName(b: Backup) {
  const at = b.createdAt.toUTC().toFormat("yyyyLLdd'T'HHmmss'Z'").toLowerCase()
  return `${PANEL_PREFIX}/${at}-${b.id}.rab`
}

function s3For(target: BackupTarget) {
  return new S3Client({
    endpoint: target.endpoint ?? '',
    region: target.region ?? 'auto',
    bucket: target.bucket ?? '',
    accessKey: target.accessKey ?? '',
    secretKey: target.revealSecret() ?? '',
  })
}

class Meter extends Transform {
  bytes = 0
  hash = createHash('sha256')
  _transform(chunk: Buffer, _e: BufferEncoding, cb: (e?: Error | null, d?: Buffer) => void) {
    this.bytes += chunk.length
    this.hash.update(chunk)
    cb(null, chunk)
  }
}

/** Snapshot, compress and encrypt the database into a temporary file. */
async function makeFile(target: BackupTarget, dir: string) {
  const snap = join(dir, `snap-${randomUUID()}.sqlite3`)
  const out = join(dir, `panel-${randomUUID()}.rab`)
  // The path is ours (no user input); VACUUM INTO gives a consistent copy
  // while the panel keeps running.
  await db.rawQuery(`VACUUM INTO '${snap.replaceAll("'", "''")}'`)
  try {
    const { size } = await stat(snap)
    const meter = new Meter()
    const key = Buffer.from(target.revealEncryptionKey(), 'base64')
    await pipeline(
      createReadStream(snap),
      createGzip(),
      new RabEncrypt(key),
      meter,
      createWriteStream(out, { mode: 0o600 })
    )
    return { file: out, dumpBytes: size, sizeBytes: meter.bytes, sha256: meter.hash.digest('hex') }
  } finally {
    await rm(snap, { force: true })
  }
}

async function store(
  target: BackupTarget,
  object: string,
  f: { file: string; sizeBytes: number; sha256: string }
) {
  const key = target.prefix + object
  if (target.kind === 's3') {
    await s3For(target).putFile(key, f.file, f.sizeBytes, f.sha256)
    return
  }
  const p = localPath(object)
  await mkdir(dirname(p), { recursive: true, mode: 0o700 })
  await rename(f.file, p)
}

type RunOptions = {
  operationId: string
  trigger: 'manual' | 'schedule'
  schedule?: BackupSchedule | null
}

/** Back up the panel's database now. Throws (after recording) on failure. */
export async function runPanelBackup(target: BackupTarget, opts: RunOptions) {
  if (
    db.connection().dialect.name !== 'better-sqlite3' &&
    db.connection().dialect.name !== 'sqlite3'
  ) {
    throw new Error(
      "Panel backups cover the built-in SQLite database. On Postgres, back up with pg_dump or your provider's backups"
    )
  }
  const backup = new Backup()
  backup.merge({
    addonId: null,
    targetId: target.id,
    scheduleId: opts.schedule?.id ?? null,
    serverId: null,
    addonName: PANEL_NAME,
    addonKind: PANEL_KIND,
    status: 'running',
    trigger: opts.trigger,
    operationId: opts.operationId,
    object: '',
    createdAt: DateTime.now(),
  })
  backup.id = randomUUID()
  backup.object = panelObjectName(backup)
  await backup.save()

  const work = join(panelBackupDir(), '.work')
  await mkdir(work, { recursive: true, mode: 0o700 })
  let file: string | null = null
  try {
    const f = await makeFile(target, work)
    file = f.file
    await store(target, backup.object, f)
    backup.merge({
      status: 'succeeded',
      sizeBytes: f.sizeBytes,
      dumpBytes: f.dumpBytes,
      sha256: f.sha256,
      finishedAt: DateTime.now(),
    })
    await backup.save()
  } catch (error) {
    const message = String((error as Error).message).slice(0, 1000)
    backup.merge({ status: 'failed', error: message, finishedAt: DateTime.now() })
    await backup.save()
    await emit(
      'backup.failed',
      'panel',
      null,
      `Panel backup to ${target.name} failed: ${message.slice(0, 300)}`
    )
    throw error
  } finally {
    if (file) await rm(file, { force: true })
  }
  return backup
}

/** Remove a panel backup's file from its target. */
export async function deletePanelObject(target: BackupTarget, object: string) {
  if (target.kind === 's3') return s3For(target).delete(target.prefix + object)
  await rm(localPath(object), { force: true })
}
