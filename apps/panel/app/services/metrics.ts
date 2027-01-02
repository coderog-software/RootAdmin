import { DateTime } from 'luxon'
import db from '@adonisjs/lucid/services/db'
import MetricSample from '#models/metric_sample'
import Server from '#models/server'
import { report } from '#services/alerts'
import { pruneTraffic } from '#services/traffic'

/**
 * Metric history (M11). Heartbeats arrive every 30 seconds; one sample per
 * server per minute is kept for 7 days, which is about 10,000 rows per
 * server. Threshold alerts are evaluated as samples arrive.
 */

export const RETENTION_DAYS = { metrics: 7, uptime: 7, alerts: 90 }
/** A server is reported offline after this long without a heartbeat. */
export const OFFLINE_AFTER_MINUTES = 3
/** Consecutive samples (minutes) above the threshold before CPU or memory alerts fire. */
const SUSTAINED = { 'server.cpu': 5, 'server.memory': 3, 'server.disk': 1 } as const

export type ContainerStat = { name: string; cpuPercent: number; memMb: number; memPercent: number }
export type Metrics = {
  load?: number[]
  memTotalMb?: number
  memAvailableMb?: number
  diskTotalGb?: number
  diskFreeGb?: number
  cpuPercent?: number
  containers?: ContainerStat[]
}

const pct = (used: number, total: number) => Math.round((used / total) * 1000) / 10

export async function recordSample(server: Server, m: Metrics, now = DateTime.now()) {
  const last = await MetricSample.query()
    .where('server_id', server.id)
    .orderBy('at', 'desc')
    .first()
  if (last && now.diff(last.at, 'seconds').seconds < 50) return null
  const sample = await MetricSample.create({
    serverId: server.id,
    at: now,
    cpu: m.cpuPercent ?? null,
    load1: m.load?.[0] ?? null,
    memPct:
      m.memTotalMb && m.memAvailableMb !== undefined
        ? pct(m.memTotalMb - m.memAvailableMb, m.memTotalMb)
        : null,
    diskPct:
      m.diskTotalGb && m.diskFreeGb !== undefined
        ? pct(m.diskTotalGb - m.diskFreeGb, m.diskTotalGb)
        : null,
    containers: m.containers?.length ? JSON.stringify(m.containers.slice(0, 200)) : null,
  })
  await evaluate(server)
  return sample
}

/** Fire or resolve the server's alerts from its latest samples. */
async function evaluate(server: Server) {
  const subject = `server:${server.id}`
  await report('server.offline', subject, server.id, () => ({
    firing: false,
    message: `${server.name} is reporting again`,
  }))
  const recent = await MetricSample.query()
    .where('server_id', server.id)
    .orderBy('at', 'desc')
    .limit(5)
  const metrics = [
    ['server.cpu', 'cpu', 'CPU'],
    ['server.memory', 'memPct', 'Memory'],
    ['server.disk', 'diskPct', 'Disk'],
  ] as const
  for (const [event, field, label] of metrics) {
    await report(event, subject, server.id, (rule) => {
      const limit = rule.threshold ?? 90
      const values = recent.slice(0, SUSTAINED[event]).map((s) => s[field])
      const latest = values[0]
      if (latest === null || latest === undefined) return null
      if (values.length === SUSTAINED[event] && values.every((v) => v !== null && v >= limit)) {
        return {
          firing: true,
          message: `${label} on ${server.name} is ${latest}% (limit ${limit}%)`,
        }
      }
      if (latest < limit) {
        return { firing: false, message: `${label} on ${server.name} is back to ${latest}%` }
      }
      return null
    })
  }
}

/** Report servers that stopped sending heartbeats. */
export async function checkOffline(now = DateTime.now()) {
  const servers = await Server.query().whereNotNull('enrolled_at').whereNull('disabled_at')
  for (const server of servers) {
    const seen = server.lastSeenAt
    if (!seen) continue
    const minutes = Math.floor(now.diff(seen, 'minutes').minutes)
    if (minutes < OFFLINE_AFTER_MINUTES) continue
    await report('server.offline', `server:${server.id}`, server.id, () => ({
      firing: true,
      message: `${server.name} has not reported for ${minutes} minutes`,
    }))
  }
}

/** Drop history past its retention. */
export async function prune(now = DateTime.now()) {
  const before = (days: number) => now.minus({ days }).toUTC().toSQL({ includeOffset: false })!
  await db.from('metric_samples').where('at', '<', before(RETENTION_DAYS.metrics)).delete()
  await db.from('uptime_results').where('at', '<', before(RETENTION_DAYS.uptime)).delete()
  await db.from('alert_events').where('at', '<', before(RETENTION_DAYS.alerts)).delete()
  await pruneTraffic(now)
}

/** Samples for charts, oldest first. */
export async function history(serverId: string, hours: number) {
  const rows = await MetricSample.query()
    .where('server_id', serverId)
    .where('at', '>=', DateTime.now().minus({ hours }).toUTC().toSQL({ includeOffset: false })!)
    .orderBy('at', 'asc')
  return rows.map((r) => ({
    at: r.at.toISO()!,
    cpu: r.cpu,
    load1: r.load1,
    memPct: r.memPct,
    diskPct: r.diskPct,
  }))
}
