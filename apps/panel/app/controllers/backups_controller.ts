import Addon from '#models/addon'
import Backup from '#models/backup'
import BackupSchedule from '#models/backup_schedule'
import BackupTarget from '#models/backup_target'
import Server from '#models/server'
import { actorFrom } from '#services/actor'
import { audit } from '#services/audit_log'
import { canBackUp, describeTarget } from '#services/backups'
import { PANEL_NAME } from '#services/panel_backup'
import { nextRun } from '#services/cron'
import { describe, operations } from '#app/operations/index'
import { denyRequest } from '#app/operations/policy'
import type { HttpContext } from '@adonisjs/core/http'

export function presentTarget(t: BackupTarget) {
  return {
    id: t.id,
    name: t.name,
    kind: t.kind,
    where: describeTarget(t),
    lastTestedAt: t.lastTestedAt?.toISO() ?? null,
    lastError: t.lastError,
  }
}

export function presentBackup(b: Backup, targetNames: Map<string, string>) {
  return {
    id: b.id,
    addonId: b.addonId,
    addonName: b.addonName,
    addonKind: b.addonKind,
    targetId: b.targetId,
    targetName: targetNames.get(b.targetId) ?? 'Unknown',
    status: b.status,
    trigger: b.trigger,
    sizeBytes: b.sizeBytes === null ? null : Number(b.sizeBytes),
    error: b.error,
    operationId: b.operationId,
    createdAt: b.createdAt.toISO()!,
    finishedAt: b.finishedAt?.toISO() ?? null,
  }
}

export function presentSchedule(
  s: BackupSchedule,
  names: Map<string, string>,
  addonNames: Map<string, string>
) {
  let next: string | null = null
  try {
    next = nextRun(s.schedule)?.toISOString() ?? null
  } catch {
    next = null
  }
  return {
    id: s.id,
    addonId: s.addonId,
    addonName: s.addonId ? (addonNames.get(s.addonId) ?? 'Unknown') : PANEL_NAME,
    targetId: s.targetId,
    targetName: names.get(s.targetId) ?? 'Unknown',
    schedule: s.schedule,
    keep: s.keep,
    enabled: !!s.enabled,
    nextRunAt: next,
    lastRunAt: s.lastRunAt?.toISO() ?? null,
    lastOperationId: s.lastOperationId,
  }
}

export function backupCatalog(ctx: HttpContext) {
  const actor = actorFrom(ctx)
  return operations
    .all()
    .filter((d) => d.name.startsWith('backup.') && denyRequest(d, actor) === null)
    .map(describe)
}

/** Backups (M12). Changes run as backup.* operations. */
export default class BackupsController {
  async index(ctx: HttpContext) {
    const targets = await BackupTarget.query().orderBy('name')
    const targetNames = new Map(targets.map((t) => [t.id, t.name]))
    const addons = await Addon.query().orderBy('name')
    const addonNames = new Map(addons.map((a) => [a.id, a.name]))
    const schedules = await BackupSchedule.query().orderBy('created_at')
    const backups = await Backup.query()
      .whereNot('status', 'deleted')
      .orderBy('created_at', 'desc')
      .limit(100)
    const servers = await Server.query().whereNotNull('enrolled_at').orderBy('name')
    return ctx.inertia.render('backups/index', {
      targets: targets.map(presentTarget),
      schedules: schedules.map((s) => presentSchedule(s, targetNames, addonNames)),
      backups: backups.map((b) => presentBackup(b, targetNames)),
      addons: addons
        .filter((a) => canBackUp(a.kind))
        .map((a) => ({ id: a.id, name: a.name, kind: a.kind })),
      servers: servers.map((s) => ({ id: s.id, name: s.name })),
      catalog: backupCatalog(ctx),
    })
  }

  /** POST /backups/targets/:id/key (admins): show the encryption key once, audited. */
  async revealKey(ctx: HttpContext) {
    const target = await BackupTarget.findOrFail(ctx.params.id)
    await audit(ctx, 'backup.key.revealed', {
      target: `backup_target:${target.id}`,
      meta: { name: target.name },
    })
    ctx.session.flash('backupKey', target.revealEncryptionKey())
    return ctx.response.redirect().back()
  }
}
