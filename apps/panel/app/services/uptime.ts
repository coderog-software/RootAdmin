import { DateTime } from 'luxon'
import db from '@adonisjs/lucid/services/db'
import logger from '@adonisjs/core/services/logger'
import UptimeCheck from '#models/uptime_check'
import UptimeResult from '#models/uptime_result'
import { report } from '#services/alerts'
import { safeRequest } from '#services/safe_http'

/**
 * Uptime checks (M11): the panel requests each URL on its interval. 2xx and
 * 3xx count as up (redirects are not followed). Two failures in a row mark
 * a check down, so one dropped packet does not page anyone.
 */

export const FAILURES_TO_DOWN = 2
const sql = (d: DateTime) => d.toUTC().toSQL({ includeOffset: false })!

export async function probe(url: string) {
  try {
    const res = await safeRequest(url, { timeoutMs: 10_000 })
    const ok = res.status >= 200 && res.status < 400
    return {
      ok,
      statusCode: res.status,
      latencyMs: res.latencyMs,
      error: ok ? null : `HTTP ${res.status}`,
    }
  } catch (error) {
    return {
      ok: false,
      statusCode: null,
      latencyMs: null,
      error: (error as Error).message.slice(0, 300),
    }
  }
}

/** Run one check now and record the result and any change of state. */
export async function runCheck(check: UptimeCheck, now = DateTime.now()) {
  const r = await probe(check.url)
  await UptimeResult.create({ checkId: check.id, at: now, ...r })
  const failures = r.ok ? 0 : check.failures + 1
  const before = check.status
  const status = r.ok ? 'up' : failures >= FAILURES_TO_DOWN ? 'down' : before
  check.merge({
    failures,
    status,
    lastCheckedAt: now,
    lastStatusCode: r.statusCode,
    lastLatencyMs: r.latencyMs,
    lastError: r.error,
    ...(status !== before ? { lastChangeAt: now } : {}),
  })
  await check.save()
  if (status !== before && (status === 'down' || before === 'down')) {
    await report('uptime.down', `check:${check.id}`, null, () =>
      status === 'down'
        ? { firing: true, message: `${check.name} is down: ${r.error} (${check.url})` }
        : { firing: false, message: `${check.name} is up again (${check.url})` }
    )
  }
  return r
}

/** Run every enabled check whose interval has passed. Safe with several panel processes. */
export async function runDue(now = DateTime.now()) {
  const checks = await UptimeCheck.query().where('enabled', true)
  const due: UptimeCheck[] = []
  for (const check of checks) {
    // A few seconds of slack so a 60 s check is not skipped by timer jitter.
    const cutoff = sql(now.minus({ seconds: check.intervalSeconds - 5 }))
    const claimed = await db
      .from('uptime_checks')
      .where('id', check.id)
      .where((q) => q.whereNull('last_checked_at').orWhere('last_checked_at', '<=', cutoff))
      .update({ last_checked_at: sql(now) })
    if (Number(Array.isArray(claimed) ? claimed[0] : claimed) > 0) due.push(check)
  }
  await Promise.all(
    due.map((c) =>
      runCheck(c, now).catch((error) => logger.warn({ err: error, check: c.id }, 'uptime check'))
    )
  )
  return due.length
}

/** Uptime percentage and average latency over the last `hours`. */
export async function summary(checkId: string, hours: number) {
  const row = await db
    .from('uptime_results')
    .where('check_id', checkId)
    .where('at', '>=', sql(DateTime.now().minus({ hours })))
    .select(
      db.raw('count(*) as total'),
      db.raw('sum(case when ok then 1 else 0 end) as up'),
      db.raw('avg(latency_ms) as latency')
    )
    .first()
  const total = Number(row?.total ?? 0)
  return {
    uptime: total ? Math.round((Number(row.up) / total) * 10000) / 100 : null,
    latencyMs:
      row?.latency === null || row?.latency === undefined ? null : Math.round(Number(row.latency)),
    samples: total,
  }
}

export async function results(checkId: string, hours: number) {
  const rows = await UptimeResult.query()
    .where('check_id', checkId)
    .where('at', '>=', sql(DateTime.now().minus({ hours })))
    .orderBy('at', 'asc')
  return rows.map((r) => ({ at: r.at.toISO()!, ok: !!r.ok, latencyMs: r.latencyMs }))
}
