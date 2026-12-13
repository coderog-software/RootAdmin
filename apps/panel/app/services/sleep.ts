import { DateTime } from 'luxon'
import db from '@adonisjs/lucid/services/db'
import logger from '@adonisjs/core/services/logger'
import Deployment from '#models/deployment'
import Domain from '#models/domain'
import Process from '#models/process'
import Project from '#models/project'
import Server from '#models/server'
import engine from '#services/operation_engine'
import { systemActor } from '#services/actor'
import { suspendedProjects } from '#services/customer_limits'

/**
 * Scale to zero (M16 part 3): which deployments are idle, and turning a
 * request on a sleeping hostname into a wake operation.
 */

export const MIN_SLEEP_MINUTES = 5
export const MAX_SLEEP_MINUTES = 7 * 24 * 60
/** Request counts reach the panel in batches; this covers the delay. */
const INGEST_GRACE_MINUTES = 2
/** A wake already asked for is not asked again for this long. */
const WAKE_RETRY_SECONDS = 60

const sql = (d: DateTime) => d.toUTC().toSQL({ includeOffset: false })!

/** Why a project's server cannot run it asleep, or null when it can. */
export async function cannotSleep(project: Project) {
  const server = await Server.find(project.serverId)
  let facts: { accessLog?: boolean; wake?: boolean } = {}
  try {
    facts = server?.facts ? JSON.parse(server.facts) : {}
  } catch {}
  if (!facts.wake) {
    return "The agent on the project's server has no wake page: update it, configure its edge, and leave edge.wake_addr on"
  }
  if (!facts.accessLog) {
    return 'The project\'s server does not send request counts (edge.access_log_addr is "off"), so idle cannot be measured'
  }
  const workers = await Process.query().where('project_id', project.id).first()
  if (workers) return 'Projects with workers cannot sleep: workers must keep running'
  return null
}

/** Active, awake deployments with no request for their project's sleep time. */
export async function idleDeployments(now = DateTime.now()) {
  const projects = await Project.query().whereNotNull('sleep_after_minutes')
  const out: Deployment[] = []
  for (const project of projects) {
    if (await cannotSleep(project)) continue
    const live = await Deployment.query()
      .where('project_id', project.id)
      .where('status', 'active')
      .whereNull('sleeping_at')
      .whereNotNull('hostname')
    for (const d of live) {
      const row = await db.from('request_stats').where('host', d.hostname!).max('at as at').first()
      // SQLite returns text, Postgres a Date.
      const at = row?.at
      const last = at
        ? at instanceof Date
          ? DateTime.fromJSDate(at)
          : DateTime.fromSQL(String(at), { zone: 'utc' })
        : null
      const since = [
        last?.plus({ minutes: 1 + INGEST_GRACE_MINUTES }),
        d.finishedAt,
        d.wokenAt,
        // Turning sleep on does not count history from before.
        project.updatedAt,
      ].filter((t): t is DateTime => !!t?.isValid)
      const base = DateTime.max(...since)
      if (base && now.diff(base, 'minutes').minutes >= project.sleepAfterMinutes!) out.push(d)
    }
  }
  return out
}

/** Ask for every idle deployment to sleep. Returns how many were asked. */
export async function sleepIdle(now = DateTime.now()) {
  let asked = 0
  for (const d of await idleDeployments(now)) {
    try {
      await engine.request(
        'project.sleep',
        { projectId: d.projectId, deploymentId: d.id },
        { ...systemActor, name: 'Scale to zero' }
      )
      asked++
    } catch (error) {
      logger.error({ err: error, deployment: d.id }, 'could not request sleep')
    }
  }
  return asked
}

/**
 * A request reached a sleeping hostname on this server: wake its project,
 * at most once a minute however many requests arrive.
 */
export async function requestWake(server: Server, host: string) {
  const domain = await Domain.query()
    .where('hostname', host.toLowerCase())
    .where('server_id', server.id)
    .first()
  if (!domain?.projectId) return { wake: false }
  const paused = await suspendedProjects([domain.projectId])
  if (paused.size) return { wake: false }
  const d = await Deployment.query()
    .where('project_id', domain.projectId)
    .where('hostname', domain.hostname)
    .where('status', 'active')
    .whereNotNull('sleeping_at')
    .first()
  if (!d) return { wake: false }
  const now = DateTime.now()
  const claimed = await db
    .from('deployments')
    .where('id', d.id)
    .whereNotNull('sleeping_at')
    .where((q) =>
      q
        .whereNull('wake_requested_at')
        .orWhere('wake_requested_at', '<', sql(now.minus({ seconds: WAKE_RETRY_SECONDS })))
    )
    .update({ wake_requested_at: sql(now) })
  if (!(Number(Array.isArray(claimed) ? claimed[0] : claimed) > 0))
    return { wake: true, queued: false }
  await engine.request(
    'project.wake',
    { projectId: d.projectId, deploymentId: d.id },
    { ...systemActor, name: 'Scale to zero' }
  )
  return { wake: true, queued: true }
}
