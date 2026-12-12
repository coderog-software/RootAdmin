import vine from '@vinejs/vine'
import { DateTime } from 'luxon'
import Addon from '#models/addon'
import Backup from '#models/backup'
import BackupSchedule from '#models/backup_schedule'
import BackupTarget from '#models/backup_target'
import Server from '#models/server'
import { defineOperation } from '#app/operations/registry'
import { PANEL_KIND, runPanelBackup } from '#services/panel_backup'
import {
  BACKUP_TIMEOUT_MS,
  PREFIX,
  S3_BUCKET,
  S3_REGION,
  TARGET_KINDS,
  type TargetKind,
  applyRetention,
  canBackUp,
  checkEndpoint,
  deleteBackup,
  describeTarget,
  restoreBackup,
  runBackup,
  testArgs,
} from '#services/backups'
import { parseCron } from '#services/cron'
import { runOnServer } from '#services/server_jobs'

/** Backups and restore (M12). */

type TargetInput = {
  name: string
  kind: TargetKind
  endpoint?: string
  region?: string
  bucket?: string
  prefix?: string
  accessKey?: string
  secretKey?: string
}

defineOperation({
  name: 'backup.target.set',
  version: 1,
  title: 'Add a backup target',
  description:
    "Where backups go: any S3-compatible bucket (AWS S3, Cloudflare R2, Backblaze B2, Wasabi, MinIO, Garage), or the add-on's own server disk. A random encryption key is created for the target; every backup is encrypted with it before it leaves the server.",
  scope: 'backups:write',
  minRole: 'admin',
  risk: 'medium',
  input: vine.create({
    name: vine.string().trim().minLength(2).maxLength(80),
    kind: vine.enum(TARGET_KINDS),
    endpoint: vine.string().trim().maxLength(300).optional(),
    region: vine.string().trim().toLowerCase().regex(S3_REGION).optional(),
    bucket: vine.string().trim().regex(S3_BUCKET).optional(),
    prefix: vine.string().trim().regex(PREFIX).optional(),
    accessKey: vine
      .string()
      .trim()
      .regex(/^[A-Za-z0-9+/=_-]{3,128}$/)
      .optional(),
    secretKey: vine.string().trim().minLength(8).maxLength(256).optional(),
  }),
  fields: [
    { name: 'name', label: 'Name', type: 'text', help: 'e.g. Offsite R2' },
    { name: 'kind', label: 'Type', type: 'select', options: TARGET_KINDS },
    {
      name: 'endpoint',
      label: 'S3 endpoint',
      type: 'text',
      optional: true,
      help: 'e.g. https://<account>.r2.cloudflarestorage.com or https://s3.eu-west-1.amazonaws.com',
    },
    {
      name: 'region',
      label: 'Region',
      type: 'text',
      optional: true,
      help: 'e.g. auto or eu-west-1',
    },
    { name: 'bucket', label: 'Bucket', type: 'text', optional: true },
    {
      name: 'prefix',
      label: 'Folder',
      type: 'text',
      optional: true,
      help: 'Optional, ending in /, e.g. rootadmin/',
    },
    { name: 'accessKey', label: 'Access key ID', type: 'text', optional: true },
    {
      name: 'secretKey',
      label: 'Secret access key',
      type: 'text',
      optional: true,
      sensitive: true,
    },
  ],
  idempotent: false,
  maxAttempts: 1,
  async run(input: TargetInput, ctx) {
    const target = new BackupTarget()
    target.merge({ name: input.name, kind: input.kind, prefix: '', createdById: ctx.actor.id })
    if (input.kind === 's3') {
      if (!input.endpoint || !input.bucket || !input.accessKey || !input.secretKey) {
        throw new Error(
          'An S3 target needs an endpoint, bucket, access key ID and secret access key'
        )
      }
      const endpoint = checkEndpoint(input.endpoint)
      if (typeof endpoint !== 'string') throw new Error(endpoint.error)
      target.merge({
        endpoint,
        region: input.region || 'auto',
        bucket: input.bucket,
        prefix: input.prefix ?? '',
        accessKey: input.accessKey,
      })
      target.setSecret(input.secretKey)
    }
    target.newEncryptionKey()
    await target.save()
    return { targetId: target.id, where: describeTarget(target) }
  },
})

defineOperation({
  name: 'backup.target.remove',
  version: 1,
  title: 'Remove a backup target',
  description:
    'Removes the target, its schedules and its backup history from RootAdmin. Files already in the bucket are left there, but RootAdmin can no longer restore them, and the encryption key is gone unless you saved it.',
  scope: 'backups:write',
  minRole: 'admin',
  risk: 'high',
  input: vine.create({ targetId: vine.string().uuid() }),
  fields: [{ name: 'targetId', label: 'Target id', type: 'text' }],
  idempotent: true,
  async run(input: { targetId: string }) {
    const target = await BackupTarget.find(input.targetId)
    if (target) await target.delete()
    return { removed: !!target }
  },
})

defineOperation({
  name: 'backup.target.test',
  version: 1,
  title: 'Test a backup target',
  description:
    'Has a server write, read back and delete a small file on the target, to check the settings and the network path before the first backup.',
  scope: 'backups:write',
  minRole: 'member',
  risk: 'low',
  input: vine.create({ targetId: vine.string().uuid(), serverId: vine.string().uuid() }),
  fields: [
    { name: 'targetId', label: 'Target id', type: 'text' },
    { name: 'serverId', label: 'From server', type: 'server' },
  ],
  idempotent: true,
  maxAttempts: 1,
  async run(input: { targetId: string; serverId: string }, ctx) {
    const target = await BackupTarget.find(input.targetId)
    if (!target) throw new Error('Backup target not found')
    const server = await Server.find(input.serverId)
    if (!server) throw new Error('Server not found')
    try {
      const out = await runOnServer(
        server.id,
        'backup.test',
        testArgs(target),
        ctx.operationId,
        120_000
      )
      target.merge({ lastTestedAt: DateTime.now(), lastError: null })
      await target.save()
      return out
    } catch (error) {
      target.merge({
        lastTestedAt: DateTime.now(),
        lastError: String((error as Error).message).slice(0, 500),
      })
      await target.save()
      throw error
    }
  },
})

async function load(addonId: string, targetId: string) {
  const addon = await Addon.find(addonId)
  if (!addon) throw new Error('Add-on not found')
  if (!canBackUp(addon.kind))
    throw new Error(`Backups of ${addon.kind} add-ons are not supported yet`)
  const target = await BackupTarget.find(targetId)
  if (!target) throw new Error('Backup target not found')
  return { addon, target }
}

defineOperation({
  name: 'backup.run',
  version: 1,
  title: 'Back up a database now',
  description:
    'Dumps a PostgreSQL, MySQL, MariaDB, Redis or Valkey add-on (or copies every object of an S3 storage add-on) while it keeps running, compresses and encrypts it on the server, and stores it on a backup target.',
  scope: 'backups:write',
  minRole: 'member',
  risk: 'low',
  input: vine.create({
    addonId: vine.string().uuid(),
    targetId: vine.string().uuid(),
    scheduleId: vine.string().uuid().optional(),
  }),
  fields: [
    { name: 'addonId', label: 'Add-on id', type: 'text' },
    { name: 'targetId', label: 'Target id', type: 'text' },
  ],
  // Running it twice only makes a second backup, but never retry a backup
  // that failed for a reason that will not change.
  idempotent: false,
  maxAttempts: 1,
  timeoutMs: BACKUP_TIMEOUT_MS + 60_000,
  async run(input: { addonId: string; targetId: string; scheduleId?: string }, ctx) {
    const { addon, target } = await load(input.addonId, input.targetId)
    const schedule = input.scheduleId ? await BackupSchedule.find(input.scheduleId) : null
    const { backup, pruned } = await runBackup(addon, target, {
      operationId: ctx.operationId,
      trigger: schedule ? 'schedule' : 'manual',
      schedule,
    })
    return {
      backupId: backup.id,
      object: backup.object,
      sizeBytes: backup.sizeBytes,
      target: target.name,
      oldBackupsDeleted: pruned,
    }
  },
})

defineOperation({
  name: 'backup.schedule.set',
  version: 1,
  title: 'Schedule backups',
  description:
    'Backs up an add-on to a target on a cron schedule (UTC) and keeps the newest scheduled backups, deleting older ones after each new backup succeeds.',
  scope: 'backups:write',
  minRole: 'member',
  risk: 'medium',
  input: vine.create({
    addonId: vine.string().uuid(),
    targetId: vine.string().uuid(),
    schedule: vine.string().trim().maxLength(100),
    keep: vine.number().withoutDecimals().min(1).max(1000),
    enabled: vine.boolean().optional(),
  }),
  fields: [
    { name: 'addonId', label: 'Add-on id', type: 'text' },
    { name: 'targetId', label: 'Target id', type: 'text' },
    {
      name: 'schedule',
      label: 'Schedule (cron, UTC)',
      type: 'text',
      help: 'e.g. 0 3 * * * for 03:00 daily',
    },
    {
      name: 'keep',
      label: 'Keep',
      type: 'text',
      help: 'How many scheduled backups to keep, e.g. 7',
    },
  ],
  idempotent: true,
  maxAttempts: 1,
  async run(
    input: { addonId: string; targetId: string; schedule: string; keep: number; enabled?: boolean },
    ctx
  ) {
    const { addon, target } = await load(input.addonId, input.targetId)
    try {
      parseCron(input.schedule)
    } catch (error) {
      throw new Error(`Invalid schedule: ${(error as Error).message}`)
    }
    if (target.kind === 'local' && input.keep > 100) {
      throw new Error('Keep at most 100 backups on the server disk')
    }
    const schedule =
      (await BackupSchedule.query()
        .where('addon_id', addon.id)
        .where('target_id', target.id)
        .first()) ?? new BackupSchedule()
    schedule.merge({
      addonId: addon.id,
      targetId: target.id,
      schedule: input.schedule,
      keep: input.keep,
      enabled: input.enabled ?? true,
    })
    if (!schedule.$isPersisted) schedule.createdById = ctx.actor.id
    await schedule.save()
    return {
      scheduleId: schedule.id,
      addon: addon.name,
      target: target.name,
      schedule: input.schedule,
    }
  },
})

defineOperation({
  name: 'backup.schedule.remove',
  version: 1,
  title: 'Stop scheduled backups',
  description: 'Removes a backup schedule. Backups already taken are kept.',
  scope: 'backups:write',
  minRole: 'member',
  risk: 'medium',
  input: vine.create({ scheduleId: vine.string().uuid() }),
  fields: [{ name: 'scheduleId', label: 'Schedule id', type: 'text' }],
  idempotent: true,
  maxAttempts: 1,
  async run(input: { scheduleId: string }) {
    const schedule = await BackupSchedule.find(input.scheduleId)
    if (schedule && !schedule.addonId) {
      throw new Error('This is the panel backup schedule; use backup.panel.schedule.remove')
    }
    if (schedule) await schedule.delete()
    return { removed: !!schedule }
  },
})

defineOperation({
  name: 'backup.restore',
  version: 1,
  title: 'Restore a backup',
  description:
    "Replaces an add-on's data with a backup. The backup is downloaded, decrypted and checked in full before anything changes. Redis and Valkey restart briefly; a storage bucket is made to hold exactly the backed-up objects. Data written since the backup is lost.",
  scope: 'backups:write',
  minRole: 'admin',
  risk: 'high',
  input: vine.create({
    backupId: vine.string().uuid(),
    // Restore into another add-on of the same kind, e.g. a fresh copy to inspect.
    addonId: vine.string().uuid().optional(),
  }),
  fields: [
    { name: 'backupId', label: 'Backup id', type: 'text' },
    {
      name: 'addonId',
      label: 'Into add-on id',
      type: 'text',
      optional: true,
      help: 'Leave empty to restore into the add-on it came from.',
    },
  ],
  idempotent: false,
  maxAttempts: 1,
  timeoutMs: BACKUP_TIMEOUT_MS + 60_000,
  async run(input: { backupId: string; addonId?: string }, ctx) {
    const backup = await Backup.find(input.backupId)
    if (!backup) throw new Error('Backup not found')
    if (backup.addonKind === PANEL_KIND) {
      throw new Error(
        'A panel backup is restored offline with "node ace backup:decrypt" while the panel is stopped'
      )
    }
    const addon = await Addon.find(input.addonId ?? backup.addonId ?? '')
    if (!addon) throw new Error('Add-on not found; choose one to restore into')
    const target = await BackupTarget.find(backup.targetId)
    if (!target) throw new Error('Backup target not found')
    await restoreBackup(backup, addon, target, ctx.operationId)
    return { restored: true, addon: addon.name, from: backup.object }
  },
})

defineOperation({
  name: 'backup.delete',
  version: 1,
  title: 'Delete a backup',
  description: 'Deletes the backup file from its target. It cannot be restored afterwards.',
  scope: 'backups:write',
  minRole: 'admin',
  risk: 'medium',
  input: vine.create({ backupId: vine.string().uuid() }),
  fields: [{ name: 'backupId', label: 'Backup id', type: 'text' }],
  idempotent: true,
  async run(input: { backupId: string }, ctx) {
    const backup = await Backup.find(input.backupId)
    if (!backup) return { deleted: false }
    const target = await BackupTarget.find(backup.targetId)
    if (!target) throw new Error('Backup target not found')
    await deleteBackup(backup, target, ctx.operationId)
    return { deleted: true, object: backup.object }
  },
})

async function loadTarget(targetId: string) {
  const target = await BackupTarget.find(targetId)
  if (!target) throw new Error('Backup target not found')
  return target
}

const PANEL_NOTE =
  " To restore it you need the target's key (Show key) and the panel's APP_KEY, so keep both somewhere safe outside this server."

defineOperation({
  name: 'backup.panel.run',
  version: 1,
  title: 'Back up the panel',
  description:
    "Takes a consistent copy of the panel's own database (users, settings, projects, the audit trail and encrypted secrets), compresses and encrypts it, and stores it on a backup target." +
    PANEL_NOTE,
  scope: 'backups:write',
  minRole: 'admin',
  risk: 'low',
  input: vine.create({
    targetId: vine.string().uuid(),
    scheduleId: vine.string().uuid().optional(),
  }),
  fields: [{ name: 'targetId', label: 'Target id', type: 'text' }],
  idempotent: false,
  maxAttempts: 1,
  timeoutMs: BACKUP_TIMEOUT_MS,
  async run(input: { targetId: string; scheduleId?: string }, ctx) {
    const target = await loadTarget(input.targetId)
    const schedule = input.scheduleId ? await BackupSchedule.find(input.scheduleId) : null
    if (schedule && schedule.addonId) throw new Error('Not a panel backup schedule')
    const backup = await runPanelBackup(target, {
      operationId: ctx.operationId,
      trigger: schedule ? 'schedule' : 'manual',
      schedule,
    })
    const pruned = schedule ? await applyRetention(schedule, target, ctx.operationId) : 0
    return {
      backupId: backup.id,
      object: backup.object,
      sizeBytes: backup.sizeBytes,
      target: target.name,
      oldBackupsDeleted: pruned,
    }
  },
})

defineOperation({
  name: 'backup.panel.schedule.set',
  version: 1,
  title: 'Schedule panel backups',
  description:
    "Backs up the panel's own database to a target on a cron schedule (UTC), keeping the newest scheduled backups. The panel has one schedule; setting it again replaces it." +
    PANEL_NOTE,
  scope: 'backups:write',
  minRole: 'admin',
  risk: 'medium',
  input: vine.create({
    targetId: vine.string().uuid(),
    schedule: vine.string().trim().maxLength(100),
    keep: vine.number().withoutDecimals().min(1).max(1000),
  }),
  fields: [
    { name: 'targetId', label: 'Target id', type: 'text' },
    { name: 'schedule', label: 'Schedule (cron, UTC)', type: 'text', help: 'e.g. 0 3 * * *' },
    { name: 'keep', label: 'Keep', type: 'text', help: 'e.g. 14' },
  ],
  idempotent: true,
  maxAttempts: 1,
  async run(input: { targetId: string; schedule: string; keep: number }, ctx) {
    const target = await loadTarget(input.targetId)
    try {
      parseCron(input.schedule)
    } catch (error) {
      throw new Error(`Invalid schedule: ${(error as Error).message}`)
    }
    if (target.kind === 'local' && input.keep > 100) {
      throw new Error('Keep at most 100 backups on the panel disk')
    }
    const schedule =
      (await BackupSchedule.query().whereNull('addon_id').first()) ?? new BackupSchedule()
    schedule.merge({
      addonId: null,
      targetId: target.id,
      schedule: input.schedule,
      keep: input.keep,
      enabled: true,
    })
    if (!schedule.$isPersisted) schedule.createdById = ctx.actor.id
    await schedule.save()
    return { scheduleId: schedule.id, target: target.name, schedule: input.schedule }
  },
})

defineOperation({
  name: 'backup.panel.schedule.remove',
  version: 1,
  title: 'Stop panel backups',
  description: 'Removes the panel backup schedule. Backups already taken are kept.',
  scope: 'backups:write',
  minRole: 'admin',
  risk: 'medium',
  input: vine.create({}),
  fields: [],
  idempotent: true,
  async run() {
    const removed = await BackupSchedule.query().whereNull('addon_id').delete()
    return { removed: Number(Array.isArray(removed) ? removed[0] : removed) > 0 }
  },
})
