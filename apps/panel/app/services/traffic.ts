import { DateTime } from 'luxon'
import db from '@adonisjs/lucid/services/db'
import Domain from '#models/domain'
import type Server from '#models/server'

/**
 * Request stats and privacy-first analytics (M11 part 2). The agent reads
 * Caddy's access log and sends per-minute counts per host. Nothing here can
 * identify a visitor: there are no IP addresses (only /24 or /48 networks on
 * sampled requests), no query strings and no cookies. Visitors are counted on
 * the server with a salt that is replaced every day.
 */

export const TRAFFIC_RETENTION_DAYS = { stats: 30, tops: 30, samples: 3 }
/** Distinct pages or referrers kept per host per day; more are counted as "(other)". */
const MAX_TOPS_PER_DAY = 1000
const MAX_TOPS_PER_BUCKET = 101
const OTHER = '(other)'

export type Sample = {
  at: string
  method: string
  path: string
  status: number
  durationMs: number
  bytes: number
  network?: string
  userAgent?: string
}

export type Bucket = {
  host: string
  minute: string
  requests: number
  s2xx: number
  s3xx: number
  s4xx: number
  s5xx: number
  bytes: number
  totalMs: number
  maxMs: number
  pageviews: number
  visitors: number
  paths?: Record<string, number>
  referrers?: Record<string, number>
  samples?: Sample[]
}

const sql = (d: DateTime) => d.toUTC().toSQL({ includeOffset: false })!
const knex = () => db.connection().knexQuery()
/** SQLite's two-argument max() is greatest() elsewhere. */
const greatest = () => (db.connection().dialect.name.includes('sqlite') ? 'max' : 'greatest')
/** knex raw (Lucid's db.raw is not accepted inside knex upserts). */
const raw = (q: string, bindings: string[]) => db.connection().getWriteClient().raw(q, bindings)
const inc = (table: string, col: string) => raw('?? + excluded.??', [`${table}.${col}`, col])

/** Top values for one host, day and kind, folding new ones into "(other)" past the cap. */
async function addTops(
  host: string,
  projectId: string | null,
  day: string,
  kind: 'path' | 'referrer',
  counts: Record<string, number>
) {
  // The agent sends at most 100 per bucket; never trust more than that.
  const entries = Object.entries(counts)
    .filter(([v, n]) => v && n > 0)
    .slice(0, MAX_TOPS_PER_BUCKET)
  if (!entries.length) return
  const existing = await db
    .from('request_tops')
    .where({ host, day, kind })
    .whereIn(
      'value',
      entries.map(([v]) => v)
    )
    .select('value')
  const known = new Set(existing.map((r: { value: string }) => r.value))
  const [{ total }] = await db.from('request_tops').where({ host, day, kind }).count('* as total')
  let room = MAX_TOPS_PER_DAY - Number(total)
  const rows = new Map<string, number>()
  for (const [value, n] of entries) {
    let key = value.slice(0, 300)
    if (!known.has(key) && key !== OTHER) {
      if (room > 0) room--
      else key = OTHER
    }
    rows.set(key, (rows.get(key) ?? 0) + n)
  }
  await knex()
    .table('request_tops')
    .insert(
      [...rows].map(([value, count]) => ({ project_id: projectId, host, day, kind, value, count }))
    )
    .onConflict(['host', 'day', 'kind', 'value'])
    .merge({ count: inc('request_tops', 'count') })
}

/**
 * Store a batch from a server's agent. Only hosts that this server serves
 * for RootAdmin are kept, and minutes far in the past or future are dropped.
 */
export async function ingest(server: Server, buckets: Bucket[], now = DateTime.now()) {
  const domains = await Domain.query()
    .where('server_id', server.id)
    .select('hostname', 'project_id')
  const projectOf = new Map(domains.map((d) => [d.hostname.toLowerCase(), d.projectId]))
  const oldest = now.minus({ days: 2 })
  const newest = now.plus({ minutes: 5 })
  let stored = 0
  for (const b of buckets) {
    const host = b.host.toLowerCase()
    if (!projectOf.has(host)) continue
    const at = DateTime.fromISO(b.minute, { zone: 'utc' }).startOf('minute')
    if (!at.isValid || at < oldest || at > newest) continue
    const projectId = projectOf.get(host) ?? null
    const counts = {
      requests: b.requests,
      s2xx: b.s2xx,
      s3xx: b.s3xx,
      s4xx: b.s4xx,
      s5xx: b.s5xx,
      bytes: b.bytes,
      total_ms: b.totalMs,
      pageviews: b.pageviews,
      visitors: b.visitors,
    }
    await knex()
      .table('request_stats')
      .insert({
        server_id: server.id,
        project_id: projectId,
        host,
        at: sql(at),
        max_ms: b.maxMs,
        ...counts,
      })
      .onConflict(['server_id', 'host', 'at'])
      .merge({
        ...Object.fromEntries(Object.keys(counts).map((c) => [c, inc('request_stats', c)])),
        max_ms: raw(`${greatest()}(??, excluded.max_ms)`, ['request_stats.max_ms']),
      })
    const day = at.toISODate()!
    await addTops(host, projectId, day, 'path', b.paths ?? {})
    await addTops(host, projectId, day, 'referrer', b.referrers ?? {})
    const samples = (b.samples ?? []).slice(0, 60)
    if (samples.length) {
      await db.table('request_samples').multiInsert(
        samples.map((s) => {
          const sAt = DateTime.fromISO(s.at, { zone: 'utc' })
          return {
            server_id: server.id,
            project_id: projectId,
            host,
            at: sql(sAt.isValid ? sAt : at),
            method: s.method,
            path: s.path,
            status: s.status,
            duration_ms: s.durationMs,
            bytes: s.bytes,
            network: s.network || null,
            user_agent: s.userAgent || null,
          }
        })
      )
    }
    stored++
  }
  return stored
}

/** Drop request data past its retention. */
export async function pruneTraffic(now = DateTime.now()) {
  const before = (days: number) => now.minus({ days })
  await db
    .from('request_stats')
    .where('at', '<', sql(before(TRAFFIC_RETENTION_DAYS.stats)))
    .delete()
  await db
    .from('request_tops')
    .where('day', '<', before(TRAFFIC_RETENTION_DAYS.tops).toUTC().toISODate()!)
    .delete()
  await db
    .from('request_samples')
    .where('at', '<', sql(before(TRAFFIC_RETENTION_DAYS.samples)))
    .delete()
}

export const TRAFFIC_RANGES = [1, 24, 168, 720] as const
/** Chart step per range, so each chart has at most about 170 points. */
const STEP_MINUTES: Record<number, number> = { 1: 1, 24: 10, 168: 60, 720: 360 }

type StatRow = {
  at: string | Date
  requests: number
  s2xx: number
  s3xx: number
  s4xx: number
  s5xx: number
  bytes: number
  total_ms: number
  max_ms: number
  pageviews: number
  visitors: number
}

const toDate = (v: string | Date) =>
  v instanceof Date ? DateTime.fromJSDate(v) : DateTime.fromSQL(v, { zone: 'utc' })

/** Everything the analytics page shows for one project. */
export async function summary(projectId: string, hours: number, now = DateTime.now()) {
  const step = STEP_MINUTES[hours] ?? 10
  const end = now.toUTC().startOf('minute')
  const start = end.minus({ hours })
  const rows: StatRow[] = await db
    .from('request_stats')
    .where('project_id', projectId)
    .where('at', '>=', sql(start))
    .select(
      'at',
      'requests',
      's2xx',
      's3xx',
      's4xx',
      's5xx',
      'bytes',
      'total_ms',
      'max_ms',
      'pageviews',
      'visitors'
    )

  // Dense buckets (zeros where there was no traffic), oldest first.
  const count = Math.ceil((hours * 60) / step)
  const first = end.minus({ minutes: (count - 1) * step })
  const series = Array.from({ length: count }, (_, i) => ({
    at: first.plus({ minutes: i * step }).toISO()!,
    requests: 0,
    errors: 0,
    pageviews: 0,
    visitors: 0,
    totalMs: 0,
  }))
  const totals = {
    requests: 0,
    s2xx: 0,
    s3xx: 0,
    s4xx: 0,
    s5xx: 0,
    bytes: 0,
    totalMs: 0,
    maxMs: 0,
    pageviews: 0,
    visitors: 0,
  }
  for (const r of rows) {
    const at = toDate(r.at)
    const i = Math.floor(at.diff(first, 'minutes').minutes / step)
    const s = series[Math.min(Math.max(i, 0), count - 1)]
    s.requests += Number(r.requests)
    s.errors += Number(r.s5xx)
    s.pageviews += Number(r.pageviews)
    s.visitors += Number(r.visitors)
    s.totalMs += Number(r.total_ms)
    totals.requests += Number(r.requests)
    totals.s2xx += Number(r.s2xx)
    totals.s3xx += Number(r.s3xx)
    totals.s4xx += Number(r.s4xx)
    totals.s5xx += Number(r.s5xx)
    totals.bytes += Number(r.bytes)
    totals.totalMs += Number(r.total_ms)
    totals.maxMs = Math.max(totals.maxMs, Number(r.max_ms))
    totals.pageviews += Number(r.pageviews)
    totals.visitors += Number(r.visitors)
  }

  const fromDay = start.toISODate()!
  const tops = async (kind: 'path' | 'referrer') => {
    const found: { value: string; count: number | string }[] = await db
      .from('request_tops')
      .where({ project_id: projectId, kind })
      .where('day', '>=', fromDay)
      .groupBy('value')
      .select('value')
      .sum('count as count')
      .orderBy('count', 'desc')
      .limit(10)
    return found.map((r) => ({ value: r.value, count: Number(r.count) }))
  }
  type SampleRow = {
    at: string | Date
    host: string
    method: string
    path: string
    status: number
    duration_ms: number
    network: string | null
    user_agent: string | null
  }
  const samples = async (errors: boolean) => {
    const found: SampleRow[] = await db
      .from('request_samples')
      .where('project_id', projectId)
      .where('at', '>=', sql(start))
      .where('status', errors ? '>=' : '<', 400)
      .orderBy('at', 'desc')
      .limit(25)
      .select('at', 'host', 'method', 'path', 'status', 'duration_ms', 'network', 'user_agent')
    return found.map((r) => ({
      at: toDate(r.at).toISO()!,
      host: r.host,
      method: r.method,
      path: r.path,
      status: Number(r.status),
      durationMs: Number(r.duration_ms),
      network: r.network,
      userAgent: r.user_agent,
    }))
  }

  return {
    stepMinutes: step,
    series: series.map((s) => ({
      at: s.at,
      requests: s.requests,
      errors: s.errors,
      pageviews: s.pageviews,
      visitors: s.visitors,
      avgMs: s.requests ? Math.round((s.totalMs / s.requests) * 10) / 10 : null,
    })),
    totals: {
      requests: totals.requests,
      s2xx: totals.s2xx,
      s3xx: totals.s3xx,
      s4xx: totals.s4xx,
      s5xx: totals.s5xx,
      bytes: totals.bytes,
      avgMs: totals.requests ? Math.round((totals.totalMs / totals.requests) * 10) / 10 : null,
      maxMs: totals.maxMs,
      pageviews: totals.pageviews,
      visitors: totals.visitors,
    },
    pages: await tops('path'),
    referrers: await tops('referrer'),
    errors: await samples(true),
    recent: await samples(false),
  }
}
