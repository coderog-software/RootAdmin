import { DateTime } from 'luxon'
import type Addon from '#models/addon'
import { GARAGE_REGION } from '#services/addons'
import Backup from '#models/backup'
import type BackupSchedule from '#models/backup_schedule'
import type BackupTarget from '#models/backup_target'
import { emit } from '#services/alerts'
import { PANEL_KIND, deletePanelObject } from '#services/panel_backup'
import { runOnServer } from '#services/server_jobs'

/**
 * Backups (M12). The agent dumps an add-on inside its container, compresses
 * and encrypts the stream with the target's key, and stores it on S3 or on
 * the server's disk. The panel keeps the history, the schedules and the
 * keys (encrypted with APP_KEY), and deletes old scheduled backups.
 */

/** Add-on kinds the agent can back up and restore. */
export const BACKUP_KINDS = ['postgres', 'mysql', 'mariadb', 'redis', 'valkey', 's3'] as const
export const canBackUp = (kind: string) => (BACKUP_KINDS as readonly string[]).includes(kind)

export const TARGET_KINDS = ['s3', 'local'] as const
export type TargetKind = (typeof TARGET_KINDS)[number]

/** One backup or restore may take this long (large databases, slow links). */
export const BACKUP_TIMEOUT_MS = 6 * 60 * 60_000

export const S3_BUCKET = /^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/
export const S3_REGION = /^[a-z0-9-]{1,40}$/
export const PREFIX = /^([a-z0-9][a-z0-9_.-]{0,60}\/){0,3}$/

/** Check an S3 endpoint: https, or http to a private IP (a Garage add-on). */
export function checkEndpoint(value: string): string | { error: string } {
  let url: URL
  try {
    url = new URL(value)
  } catch {
    return { error: 'Endpoint must be a URL like https://s3.example.com' }
  }
  if (
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    (url.pathname && url.pathname !== '/')
  ) {
    return { error: 'Endpoint must be just the scheme and host, like https://s3.example.com' }
  }
  if (url.protocol === 'http:') {
    const h = url.hostname
    const privateIp =
      /^(10\.|127\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)\d{1,3}\.\d{1,3}(\.\d{1,3})?$/.test(h)
    if (!privateIp) return { error: 'Endpoint must use https (http only for a private IP address)' }
  } else if (url.protocol !== 'https:') {
    return { error: 'Endpoint must use https' }
  }
  return `${url.protocol}//${url.host}`
}

/** What the agent needs to reach a target. Holds secrets: only for job args (encrypted at rest). */
export function targetArgs(t: BackupTarget) {
  if (t.kind === 'local') return { kind: 'local', prefix: '' }
  return {
    kind: 's3',
    prefix: t.prefix,
    s3: {
      endpoint: t.endpoint,
      region: t.region,
      bucket: t.bucket,
      accessKey: t.accessKey,
      secretKey: t.revealSecret() ?? '',
    },
  }
}

export function describeTarget(t: BackupTarget) {
  return t.kind === 'local'
    ? "The add-on's own server disk (the panel's, for panel backups)"
    : `${t.bucket} on ${t.endpoint ? new URL(t.endpoint).host : ''}${t.prefix ? `/${t.prefix}` : ''}`
}

/** Object name: <add-on slug>/<UTC time>-<backup id>.rab */
export function objectName(addon: Addon, backup: Backup) {
  const at = backup.createdAt.toUTC().toFormat("yyyyLLdd'T'HHmmss'Z'").toLowerCase()
  return `${addon.slug}/${at}-${backup.id}.rab`
}

/** A storage add-on's own bucket and keys; the agent adds the address. */
function sourceArgs(addon: Addon) {
  const s = addon.revealSecrets()
  return {
    region: GARAGE_REGION,
    bucket: addon.database ?? '',
    accessKey: s.accessKey ?? '',
    secretKey: s.secretKey ?? '',
  }
}

function jobArgs(b: Backup, t: BackupTarget, addon: Addon | null) {
  if (!addon) {
    return { id: b.id, addon: '', kind: b.addonKind, target: targetArgs(t), object: b.object }
  }
  return {
    id: b.id,
    addon: addon.container,
    kind: b.addonKind,
    target: targetArgs(t),
    object: b.object,
    key: t.revealEncryptionKey(),
    ...(addon.kind === 's3' ? { source: sourceArgs(addon) } : {}),
  }
}

type RunOptions = {
  operationId: string
  trigger: 'manual' | 'schedule'
  schedule?: BackupSchedule | null
}

/** Take one backup now. Throws (after recording the failure) if it fails. */
export async function runBackup(addon: Addon, target: BackupTarget, opts: RunOptions) {
  if (!canBackUp(addon.kind))
    throw new Error(`Backups of ${addon.kind} add-ons are not supported yet`)
  if (addon.status !== 'running') throw new Error(`${addon.name} is not running`)
  const backup = new Backup()
  backup.merge({
    addonId: addon.id,
    targetId: target.id,
    scheduleId: opts.schedule?.id ?? null,
    serverId: addon.serverId,
    addonName: addon.name,
    addonKind: addon.kind,
    status: 'running',
    trigger: opts.trigger,
    operationId: opts.operationId,
    object: '',
    createdAt: DateTime.now(),
  })
  backup.id = crypto.randomUUID()
  backup.object = objectName(addon, backup)
  await backup.save()
  try {
    const out = (await runOnServer(
      addon.serverId,
      'backup.create',
      jobArgs(backup, target, addon),
      opts.operationId,
      BACKUP_TIMEOUT_MS
    )) as { sizeBytes?: number; dumpBytes?: number; sha256?: string } | null
    backup.merge({
      status: 'succeeded',
      sizeBytes: out?.sizeBytes ?? null,
      dumpBytes: out?.dumpBytes ?? null,
      sha256: out?.sha256 ?? null,
      finishedAt: DateTime.now(),
    })
    await backup.save()
  } catch (error) {
    const message = String((error as Error).message).slice(0, 1000)
    backup.merge({ status: 'failed', error: message, finishedAt: DateTime.now() })
    await backup.save()
    await emit(
      'backup.failed',
      `addon:${addon.id}`,
      addon.serverId,
      `Backup of ${addon.name} to ${target.name} failed: ${message.slice(0, 300)}`
    )
    throw error
  }
  const pruned = opts.schedule ? await applyRetention(opts.schedule, target, opts.operationId) : 0
  return { backup, pruned }
}

/** Delete scheduled backups past the schedule's "keep" count. */
export async function applyRetention(
  schedule: BackupSchedule,
  target: BackupTarget,
  operationId: string
) {
  const q = Backup.query()
  if (schedule.addonId) q.where('addon_id', schedule.addonId)
  else q.whereNull('addon_id').where('addon_kind', PANEL_KIND)
  const kept = await q
    .where('target_id', target.id)
    .where('trigger', 'schedule')
    .where('status', 'succeeded')
    .orderBy('created_at', 'desc')
  let pruned = 0
  for (const old of kept.slice(Math.max(1, schedule.keep))) {
    try {
      await deleteBackup(old, target, operationId)
      pruned++
    } catch {
      // Left for the next run; the backup stays listed.
    }
  }
  return pruned
}

/** Remove a backup's file and mark it deleted. */
export async function deleteBackup(b: Backup, target: BackupTarget, operationId: string) {
  if (b.addonKind === PANEL_KIND) {
    if (b.status === 'succeeded' || b.status === 'failed') await deletePanelObject(target, b.object)
  } else if ((b.status === 'succeeded' || b.status === 'failed') && b.serverId) {
    await runOnServer(b.serverId, 'backup.delete', jobArgs(b, target, null), operationId, 120_000)
  }
  b.status = 'deleted'
  await b.save()
}

/** Replace an add-on's data with a backup. */
export async function restoreBackup(
  b: Backup,
  addon: Addon,
  target: BackupTarget,
  operationId: string
) {
  if (b.status !== 'succeeded') throw new Error('Only a successful backup can be restored')
  if (addon.kind !== b.addonKind) throw new Error('The backup is of a different kind of add-on')
  if (target.kind === 'local' && addon.serverId !== b.serverId) {
    throw new Error('This backup is on another server; restore it into an add-on on that server')
  }
  return runOnServer(
    addon.serverId,
    'backup.restore',
    jobArgs(b, target, addon),
    operationId,
    BACKUP_TIMEOUT_MS
  )
}

/** A short, unique-enough object name for a target test. */
export function testArgs(t: BackupTarget) {
  const id = crypto.randomUUID()
  return { id, target: targetArgs(t), object: `rootadmin-test/${id}.rab` }
}
