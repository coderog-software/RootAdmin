import { DateTime } from 'luxon'
import Build from '#models/build'
import Backup from '#models/backup'
import Deployment from '#models/deployment'
import Operation from '#models/operation'
import Project from '#models/project'
import Server from '#models/server'
import UptimeCheck from '#models/uptime_check'
import { operations } from '#app/operations/index'
import type { Json } from '#app/operations/present'
import type { HttpContext } from '@adonisjs/core/http'

/** Something a person should look at, with the page to do it on. */
type Attention = { tone: 'critical' | 'warning'; text: string; detail: string | null; href: string }

const ROWS = 6
const DISK_FULL = 0.9
/** A long list of problems is cut here; the pages behind them have the rest. */
const MAX_ATTENTION = 8

type Metrics = Record<string, Json> | null
const metricsOf = (s: Server): Metrics => (s.metrics ? (JSON.parse(s.metrics) as Metrics) : null)

function diskAlmostFull(m: Metrics) {
  const { diskTotalGb: total, diskFreeGb: free } = m ?? {}
  return typeof total === 'number' && typeof free === 'number' && total > 0
    ? 1 - free / total >= DISK_FULL
    : false
}

const count = (rows: { $extras: Record<string, unknown> }[]) => Number(rows[0]?.$extras.total ?? 0)
const firstLine = (text: string | null) => text?.split('\n', 1)[0].slice(0, 200) ?? null

/** Projects whose newest build failed. */
const failedBuilds = () =>
  Build.query()
    .where('status', 'failed')
    .whereNotExists((q) =>
      q
        .from('builds as later')
        .whereColumn('later.project_id', 'builds.project_id')
        .whereColumn('later.number', '>', 'builds.number')
    )
    .orderBy('created_at', 'desc')
    .limit(MAX_ATTENTION)

/** Projects whose newest production deployment failed. */
const failedDeployments = () =>
  Deployment.query()
    .where('status', 'failed')
    .where('environment', 'production')
    .whereNotExists((q) =>
      q
        .from('deployments as later')
        .where('later.environment', 'production')
        .whereColumn('later.project_id', 'deployments.project_id')
        .whereColumn('later.number', '>', 'deployments.number')
    )
    .orderBy('created_at', 'desc')
    .limit(MAX_ATTENTION)

/** Databases, buckets and the panel itself, where the newest backup failed. */
const failedBackups = () =>
  Backup.query()
    .where('status', 'failed')
    .whereNotExists((q) =>
      q
        .from('backups as later')
        .whereColumn('later.addon_kind', 'backups.addon_kind')
        .whereColumn('later.addon_name', 'backups.addon_name')
        .whereColumn('later.created_at', '>', 'backups.created_at')
    )
    .orderBy('created_at', 'desc')
    .limit(MAX_ATTENTION)

/** The first page after signing in: what runs, what needs attention, what happened. */
export default class OverviewController {
  async index({ inertia, auth }: HttpContext) {
    const user = auth.getUserOrFail()
    const servers = await Server.query().orderBy('name')
    const checks = await UptimeCheck.query().where('enabled', true).orderBy('name')
    const live = Deployment.query().where('status', 'active').where('environment', 'production')
    const [projectTotal, liveTotal, builds, deploys, backups, stuck, waiting, recent, activity] =
      await Promise.all([
        Project.query().count('* as total'),
        live.countDistinct('project_id as total'),
        failedBuilds(),
        failedDeployments(),
        failedBackups(),
        Operation.query()
          .where('status', 'needs_recovery')
          .orderBy('created_at', 'desc')
          .limit(MAX_ATTENTION),
        user.can('admin')
          ? Operation.query().where('status', 'awaiting_approval').count('* as total')
          : [],
        Deployment.query().orderBy('created_at', 'desc').limit(ROWS),
        // What people and AI agents did; the panel's own schedule would bury it.
        Operation.query()
          .whereNot('actor_kind', 'system')
          .orderBy('created_at', 'desc')
          .limit(ROWS),
      ])
    const ids = [...builds, ...deploys, ...recent].map((r) => r.projectId)
    const projects = await Project.query().whereIn('id', [...new Set(ids)])
    const nameOf = new Map(projects.map((p) => [p.id, p.name]))
    const project = (id: string) => nameOf.get(id) ?? 'Deleted project'
    const title = (name: string) => operations.get(name)?.title ?? name

    const enrolled = servers.filter((s) => s.status === 'online' || s.status === 'offline')
    const online = enrolled.filter((s) => s.status === 'online')
    const down = checks.filter((c) => c.status === 'down')
    const requests = count(waiting)
    const attention: Attention[] = [
      ...enrolled
        .filter((s) => s.status === 'offline')
        .map((s) => ({
          tone: 'critical' as const,
          text: `${s.name} is offline`,
          detail: 'Its agent has stopped reporting to the panel.',
          href: `/servers/${s.id}`,
        })),
      ...down.map((c) => ({
        tone: 'critical' as const,
        text: `${c.name} is down`,
        detail: firstLine(c.lastError),
        href: '/monitoring',
      })),
      ...stuck.map((o) => ({
        tone: 'critical' as const,
        text: `${title(o.name)} stopped halfway`,
        detail: firstLine(o.error),
        href: `/operations/${o.id}`,
      })),
      ...deploys.map((d) => ({
        tone: 'critical' as const,
        text: `The last deployment of ${project(d.projectId)} failed`,
        detail: firstLine(d.error),
        href: `/projects/${d.projectId}`,
      })),
      ...builds.map((b) => ({
        tone: 'critical' as const,
        text: `The last build of ${project(b.projectId)} failed`,
        detail: firstLine(b.error),
        href: `/builds/${b.id}`,
      })),
      ...backups.map((b) => ({
        tone: 'critical' as const,
        text: `The last backup of ${b.addonName} failed`,
        detail: firstLine(b.error),
        href: '/backups',
      })),
      ...online
        .filter((s) => diskAlmostFull(metricsOf(s)))
        .map((s) => ({
          tone: 'warning' as const,
          text: `The disk of ${s.name} is almost full`,
          detail: null,
          href: `/servers/${s.id}`,
        })),
      ...(requests
        ? [
            {
              tone: 'warning' as const,
              text: `${requests} ${requests === 1 ? 'request is' : 'requests are'} waiting for approval`,
              detail: null,
              href: '/approvals',
            },
          ]
        : []),
    ]

    return inertia.render('overview', {
      stats: {
        servers: enrolled.length,
        serversOnline: online.length,
        projects: count(projectTotal),
        projectsLive: count(liveTotal),
        checks: checks.length,
        checksUp: checks.filter((c) => c.status === 'up').length,
        checksDown: down.length,
        deploymentsWeek: count(
          await Deployment.query()
            .where(
              'created_at',
              '>',
              DateTime.now().minus({ days: 7 }).toUTC().toSQL({ includeOffset: false })!
            )
            .count('* as total')
        ),
      },
      attention: attention.slice(0, MAX_ATTENTION),
      moreAttention: Math.max(0, attention.length - MAX_ATTENTION),
      servers: servers.slice(0, ROWS).map((s) => ({
        id: s.id,
        name: s.name,
        status: s.status,
        metrics: metricsOf(s),
      })),
      deployments: recent.map((d) => ({
        id: d.id,
        number: d.number,
        status: d.status,
        environment: d.environment,
        projectId: d.projectId,
        projectName: project(d.projectId),
        createdAt: d.createdAt.toISO()!,
      })),
      activity: activity.map((o) => ({
        id: o.id,
        title: title(o.name),
        status: o.status,
        actor: o.actorName,
        createdAt: o.createdAt.toISO()!,
      })),
      canManage: user.can('admin'),
    })
  }
}
