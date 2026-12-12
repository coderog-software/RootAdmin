import db from '@adonisjs/lucid/services/db'
import logger from '@adonisjs/core/services/logger'
import { canonicalJson, redact, sha256 } from '#services/canonical'
import { actorFrom, type Actor } from '#services/actor'
import type { HttpContext } from '@adonisjs/core/http'

export const GENESIS = '0'.repeat(64)

export type Outcome = 'success' | 'failure' | 'denied' | 'pending'

export interface AuditEntry {
  actor: Actor
  action: string
  outcome: Outcome
  target?: string | null
  meta?: Record<string, unknown> | null
}

interface Row {
  at: number
  actor_id: number | null
  actor_kind: string
  actor_name: string | null
  via: string
  action: string
  target: string | null
  outcome: string
  ip: string | null
  meta: string | null
  prev_hash: string
}

/** Hash of a row's content plus the previous row's hash. Any edit changes it. */
export function eventHash(r: Row): string {
  return sha256(
    canonicalJson([
      r.prev_hash,
      Number(r.at),
      r.actor_id,
      r.actor_kind,
      r.actor_name,
      r.via,
      r.action,
      r.target,
      r.outcome,
      r.ip,
      r.meta,
    ])
  )
}

const clip = (s: string | null | undefined, n: number) => (s ? s.slice(0, n) : null)

// Writes are serialised in-process; the unique prev_hash column stops forks
// if several processes ever write at once (the loser retries).
let queue: Promise<unknown> = Promise.resolve()

async function write(entry: AuditEntry, attempt = 0): Promise<void> {
  const last = await db.from('audit_events').select('hash').orderBy('id', 'desc').first()
  const meta = entry.meta ? canonicalJson(redact(entry.meta)).slice(0, 8000) : null
  const row: Row = {
    at: Date.now(),
    actor_id: entry.actor.id,
    actor_kind: entry.actor.kind,
    actor_name: clip(entry.actor.name, 120),
    via: entry.actor.via,
    action: entry.action,
    target: clip(entry.target, 200),
    outcome: entry.outcome,
    ip: clip(entry.actor.ip, 64),
    meta,
    prev_hash: last?.hash ?? GENESIS,
  }
  try {
    await db.table('audit_events').insert({ ...row, hash: eventHash(row) })
  } catch (error) {
    if (attempt < 3 && /unique|duplicate/i.test(String(error))) return write(entry, attempt + 1)
    throw error
  }
}

export const AuditLog = {
  /**
   * Append an event. Call it after the change is committed, never inside a
   * transaction. Failures are logged and never break the request.
   */
  record(entry: AuditEntry): Promise<void> {
    const run = queue.then(() => write(entry))
    queue = run.catch((error) =>
      logger.error({ err: error, action: entry.action }, 'audit write failed')
    )
    return queue as Promise<void>
  },

  /** Walk the whole chain and recompute every hash. */
  async verify(): Promise<{ ok: boolean; checked: number; brokenAt: number | null }> {
    let prev = GENESIS
    let lastId = 0
    let checked = 0
    for (;;) {
      const rows = await db
        .from('audit_events')
        .where('id', '>', lastId)
        .orderBy('id', 'asc')
        .limit(500)
      if (!rows.length) return { ok: true, checked, brokenAt: null }
      for (const r of rows) {
        if (r.prev_hash !== prev || eventHash(r) !== r.hash) {
          return { ok: false, checked, brokenAt: r.id }
        }
        prev = r.hash
        lastId = r.id
        checked++
      }
    }
  },
}

/** Shorthand for controllers: audit an action by the current request's actor. */
export function audit(
  ctx: HttpContext,
  action: string,
  opts: {
    outcome?: Outcome
    target?: string | null
    meta?: Record<string, unknown>
    actor?: Actor
  } = {}
) {
  return AuditLog.record({
    actor: opts.actor ?? actorFrom(ctx),
    action,
    outcome: opts.outcome ?? 'success',
    target: opts.target ?? null,
    meta: opts.meta ?? null,
  })
}
