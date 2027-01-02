import Addon from '#models/addon'
import AddonLink from '#models/addon_link'
import Project from '#models/project'
import Server from '#models/server'
import { actorFrom } from '#services/actor'
import { ADDON_KINDS, connectionEnv, envNames, isKind } from '#services/addons'
import { audit } from '#services/audit_log'
import { describe, operations } from '#app/operations/index'
import { denyRequest } from '#app/operations/policy'
import Backup from '#models/backup'
import BackupSchedule from '#models/backup_schedule'
import BackupTarget from '#models/backup_target'
import { canBackUp } from '#services/backups'
import {
  backupCatalog,
  presentBackup,
  presentSchedule,
  presentTarget,
} from '#controllers/backups_controller'
import type { HttpContext } from '@adonisjs/core/http'

function presentAddon(a: Addon, serverName: string) {
  const kind = isKind(a.kind) ? ADDON_KINDS[a.kind] : null
  return {
    id: a.id,
    name: a.name,
    slug: a.slug,
    kind: a.kind,
    kindLabel: kind?.label ?? a.kind,
    version: a.version,
    host: a.container,
    port: a.port,
    username: a.username,
    database: a.database,
    memoryMb: a.memoryMb,
    status: a.status,
    lastError: a.lastError,
    operationId: a.operationId,
    serverId: a.serverId,
    serverName,
    variables: isKind(a.kind) ? envNames(a.kind) : [],
    createdAt: a.createdAt.toISO()!,
  }
}

/** Databases and storage (M10). Changes run as addon.* operations. */
export default class AddonsController {
  private catalog(ctx: HttpContext) {
    const actor = actorFrom(ctx)
    return operations
      .all()
      .filter((d) => d.name.startsWith('addon.') && denyRequest(d, actor) === null)
      .map(describe)
  }

  async index(ctx: HttpContext) {
    const addons = await Addon.query().orderBy('name')
    const servers = await Server.query().orderBy('name')
    const names = new Map(servers.map((s) => [s.id, s.name]))
    const links = await AddonLink.query()
    const counts = new Map<string, number>()
    for (const l of links) counts.set(l.addonId, (counts.get(l.addonId) ?? 0) + 1)
    return ctx.inertia.render('databases/index', {
      addons: addons.map((a) => ({
        ...presentAddon(a, names.get(a.serverId) ?? 'Unknown'),
        projects: counts.get(a.id) ?? 0,
      })),
      kinds: Object.entries(ADDON_KINDS).map(([id, k]) => ({
        id,
        label: k.label,
        versions: [...k.versions],
      })),
      servers: servers
        .filter((s) => s.status === 'online' || s.status === 'offline')
        .map((s) => ({ id: s.id, name: s.name })),
      catalog: this.catalog(ctx),
    })
  }

  async show(ctx: HttpContext) {
    const addon = await Addon.findOrFail(ctx.params.id)
    const server = await Server.find(addon.serverId)
    const links = await AddonLink.query().where('addon_id', addon.id).orderBy('id')
    const projects = await Project.query().where('server_id', addon.serverId).orderBy('name')
    const projectNames = new Map(projects.map((p) => [p.id, p.name]))
    const targets = await BackupTarget.query().orderBy('name')
    const targetNames = new Map(targets.map((t) => [t.id, t.name]))
    const backups = await Backup.query()
      .where('addon_id', addon.id)
      .whereNot('status', 'deleted')
      .orderBy('created_at', 'desc')
      .limit(50)
    const schedules = await BackupSchedule.query().where('addon_id', addon.id)
    return ctx.inertia.render('databases/show', {
      backups: backups.map((b) => presentBackup(b, targetNames)),
      backupTargets: targets.map(presentTarget),
      backupSchedules: schedules.map((s) =>
        presentSchedule(s, targetNames, new Map([[addon.id, addon.name]]))
      ),
      canBackUp: canBackUp(addon.kind),
      backupCatalog: backupCatalog(ctx),
      addon: presentAddon(addon, server?.name ?? 'Unknown'),
      links: links.map((l) => ({
        projectId: l.projectId,
        projectName: projectNames.get(l.projectId) ?? 'Unknown',
        prefix: l.prefix,
        variables: Object.keys(connectionEnv(addon, l.prefix)),
      })),
      projects: projects.map((p) => ({ id: p.id, name: p.name })),
      catalog: this.catalog(ctx),
    })
  }

  /** POST /databases/:id/reveal (admins): show the connection variables once. */
  async reveal(ctx: HttpContext) {
    const addon = await Addon.findOrFail(ctx.params.id)
    await audit(ctx, 'addon.credentials.revealed', {
      target: `addon:${addon.id}`,
      meta: { name: addon.name },
    })
    ctx.session.flash('connection', connectionEnv(addon))
    return ctx.response.redirect().back()
  }
}
