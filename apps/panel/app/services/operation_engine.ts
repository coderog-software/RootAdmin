import { DateTime } from 'luxon'
import db from '@adonisjs/lucid/services/db'
import logger from '@adonisjs/core/services/logger'
import encryption from '@adonisjs/core/services/encryption'
import User from '#models/user'
import Operation from '#models/operation'
import { operations } from '#app/operations/index'
import type { OperationDefinition } from '#app/operations/registry'
import {
  type AgentPolicy,
  denyByPolicy,
  denyDecision,
  denyRequest,
  needsApproval,
} from '#app/operations/policy'
import AgentPolicyModel from '#models/agent_policy'
import { AuditLog } from '#services/audit_log'
import { canonicalJson, sha256 } from '#services/canonical'
import type { Actor } from '#services/actor'
import { OperationError } from '#app/operations/errors'
import { denyCustomerInput } from '#app/operations/customer_access'
import { denyResellerInput } from '#app/operations/reseller_access'

export { OperationError }

const MAX_RESULT = 64 * 1024
const ENC = '$enc'

/** Sensitive fields are encrypted at rest and never shown or logged. */
function seal(def: OperationDefinition, input: Record<string, unknown>) {
  const out = { ...input }
  for (const f of def.fields) {
    if (f.sensitive && out[f.name] !== undefined)
      out[f.name] = { [ENC]: encryption.encrypt(out[f.name]) }
  }
  return out
}

function unseal(stored: Record<string, unknown>) {
  return Object.fromEntries(
    Object.entries(stored).map(([k, v]) =>
      v && typeof v === 'object' && ENC in v ? [k, encryption.decrypt((v as any)[ENC])] : [k, v]
    )
  )
}

/** Input as shown to people and API clients. */
export function visibleInput(op: Operation): Record<string, unknown> {
  const stored = JSON.parse(op.input) as Record<string, unknown>
  return Object.fromEntries(
    Object.entries(stored).map(([k, v]) => [
      k,
      v && typeof v === 'object' && ENC in v ? '[hidden]' : v,
    ])
  )
}

const target = (op: Operation) => `operation:${op.id}`
const actorOf = (op: Operation, via?: Actor['via']): Actor => ({
  id: op.actorId,
  kind: op.actorKind as Actor['kind'],
  name: op.actorName,
  role: 'n/a',
  via: via ?? (op.via as Actor['via']),
  ip: null,
})

export interface RequestOptions {
  idempotencyKey?: string | null
}

/**
 * The single path for every change in RootAdmin: validate, authorise,
 * apply policy, persist, then run on the durable queue.
 */
export class OperationEngine {
  #timer: NodeJS.Timeout | null = null
  #active = new Map<string, Promise<void>>()
  #ticking = false
  #stopping = new AbortController()
  // Server jobs wait on an agent, so allow a few at once.
  concurrency = 4

  async request(name: string, rawInput: unknown, actor: Actor, opts: RequestOptions = {}) {
    const def = operations.get(name)
    if (!def) throw new OperationError('unknown_operation', `Unknown operation "${name}"`)

    const denied = denyRequest(def, actor)
    if (denied) {
      await AuditLog.record({ actor, action: name, outcome: 'denied', meta: { reason: denied } })
      throw new OperationError('forbidden', denied)
    }

    // AI agents: their policy narrows what they may do and when a person must approve.
    let policy: AgentPolicy | undefined
    if (actor.kind === 'agent' && actor.id !== null) {
      policy = await AgentPolicyModel.for(actor.id)
      const used =
        policy.dailyLimit === null
          ? 0
          : await Operation.query()
              .where('actor_id', actor.id)
              .where(
                'created_at',
                '>=',
                DateTime.now().minus({ hours: 24 }).toUTC().toSQL({ includeOffset: false })!
              )
              .count('* as total')
              .first()
              .then((r) => Number(r?.$extras.total ?? 0))
      const refused = denyByPolicy(def, policy, used)
      if (refused) {
        await AuditLog.record({ actor, action: name, outcome: 'denied', meta: { reason: refused } })
        throw new OperationError('forbidden', refused)
      }
    }

    const input = (await def.input.validate(rawInput ?? {})) as Record<string, unknown>
    // Customers' and resellers' people (M17): allow-listed fields and ids first.
    const unauthorized =
      (await denyCustomerInput(name, input, actor)) ??
      (await denyResellerInput(name, input, actor)) ??
      def.authorize?.(input, actor) ??
      null
    if (unauthorized) {
      await AuditLog.record({
        actor,
        action: name,
        outcome: 'denied',
        meta: { reason: unauthorized },
      })
      throw new OperationError('forbidden', unauthorized)
    }
    const inputHash = sha256(canonicalJson({ name, version: def.version, input }))
    const key = opts.idempotencyKey?.trim() || null

    if (key) {
      const existing = await Operation.query()
        .where('actor_id', actor.id!)
        .where('idempotency_key', key)
        .first()
      if (existing) {
        if (existing.inputHash !== inputHash) {
          throw new OperationError(
            'conflict',
            'This Idempotency-Key was already used for a different request'
          )
        }
        return { operation: existing, replayed: true }
      }
    }

    const approval = needsApproval(def, actor, policy)
    const op = await Operation.create({
      name,
      version: def.version,
      status: approval ? 'awaiting_approval' : 'queued',
      risk: def.risk,
      input: JSON.stringify(seal(def, input)),
      inputHash,
      actorId: actor.id,
      actorKind: actor.kind,
      actorName: actor.name,
      via: actor.via,
      connectionId: actor.connectionId ?? null,
      idempotencyKey: key && actor.id !== null ? key : null,
      requiresApproval: approval,
      attempts: 0,
      maxAttempts: def.idempotent ? (def.maxAttempts ?? 3) : 1,
    })

    await AuditLog.record({
      actor,
      action: 'operation.requested',
      outcome: approval ? 'pending' : 'success',
      target: target(op),
      meta: { name, risk: def.risk, approval },
    })
    if (!approval) this.notify()
    return { operation: op, replayed: false }
  }

  async decide(id: string, approver: Actor, approve: boolean, note?: string | null) {
    const op = await Operation.find(id)
    if (!op) throw new OperationError('not_found', 'Operation not found')
    if (op.status !== 'awaiting_approval') {
      throw new OperationError('invalid_state', 'This operation is not waiting for approval')
    }
    const def = operations.get(op.name)
    if (!def) throw new OperationError('unknown_operation', `Unknown operation "${op.name}"`)

    const admins = await User.query()
      .where('kind', 'human')
      .whereIn('role', ['owner', 'admin'])
      .whereNull('disabled_at')
      .count('* as total')
    const denied = denyDecision(
      def,
      op.actorId,
      approver,
      Number(admins[0].$extras.total),
      op.connectionId !== null
    )
    if (denied) throw new OperationError('forbidden', denied)

    // Conditional update: two admins deciding at once cannot both win.
    const changed = await db
      .from('operations')
      .where('id', op.id)
      .where('status', 'awaiting_approval')
      .update({
        status: approve ? 'queued' : 'rejected',
        decided_by_id: approver.id,
        decided_at: DateTime.now().toSQL({ includeOffset: false }),
        decision_note: note?.slice(0, 280) || null,
        finished_at: approve ? null : DateTime.now().toSQL({ includeOffset: false }),
        updated_at: DateTime.now().toSQL({ includeOffset: false }),
      })
    if (!affected(changed))
      throw new OperationError('invalid_state', 'Someone else already decided')

    await AuditLog.record({
      actor: approver,
      action: approve ? 'operation.approved' : 'operation.rejected',
      outcome: 'success',
      target: target(op),
      meta: { name: op.name, selfApproved: op.actorId === approver.id, note: note ?? null },
    })
    if (approve) this.notify()
    await op.refresh()
    if (!approve) await this.#emitSettled(op)
    return op
  }

  async cancel(id: string, actor: Actor) {
    const op = await Operation.find(id)
    if (!op) throw new OperationError('not_found', 'Operation not found')
    const own = op.actorId !== null && op.actorId === actor.id
    if (!own && !(actor.kind === 'human' && ['owner', 'admin'].includes(actor.role))) {
      throw new OperationError('forbidden', 'Only the requester or an admin can cancel')
    }
    const changed = await db
      .from('operations')
      .where('id', op.id)
      .whereIn('status', ['awaiting_approval', 'queued', 'needs_recovery'])
      .update({
        status: 'cancelled',
        finished_at: DateTime.now().toSQL({ includeOffset: false }),
        updated_at: DateTime.now().toSQL({ includeOffset: false }),
      })
    if (!affected(changed))
      throw new OperationError('invalid_state', 'Only waiting operations can be cancelled')
    await AuditLog.record({
      actor,
      action: 'operation.cancelled',
      outcome: 'success',
      target: target(op),
    })
    await op.refresh()
    await this.#emitSettled(op)
    return op
  }

  /**
   * Wait up to `ms` for an operation to stop moving (finished, or waiting
   * for a person). For callers that want an answer in one round trip (MCP, CLI).
   */
  async settle(id: string, ms: number) {
    const deadline = Date.now() + ms
    for (;;) {
      const op = await Operation.findOrFail(id)
      if (!['queued', 'running'].includes(op.status) || Date.now() >= deadline) return op
      // Without a worker loop (tests, CLI), run due work ourselves.
      if (!this.#timer) await this.tick()
      await new Promise((r) => setTimeout(r, 250))
    }
  }

  /* ---------------------------------------------------------------- worker */

  /**
   * On boot: anything left "running" was interrupted by a crash or restart.
   * Idempotent operations go back on the queue; the rest wait for a person.
   */
  async recover() {
    const stuck = await Operation.query().where('status', 'running')
    for (const op of stuck) {
      const def = operations.get(op.name)
      const retry = def?.idempotent && op.attempts < op.maxAttempts
      op.status = retry ? 'queued' : 'needs_recovery'
      op.error = retry
        ? null
        : 'Interrupted by a restart. Check the target, then cancel or request it again.'
      await op.save()
      await AuditLog.record({
        actor: actorOf(op, 'system'),
        action: 'operation.recovered',
        outcome: retry ? 'success' : 'failure',
        target: target(op),
        meta: { name: op.name, requeued: retry },
      })
    }
    return stuck.length
  }

  start(intervalMs = 1000) {
    if (this.#timer) return
    this.#stopping = new AbortController()
    this.#timer = setInterval(() => void this.tick(), intervalMs)
    this.#timer.unref()
    void this.tick()
  }

  async stop() {
    if (this.#timer) clearInterval(this.#timer)
    this.#timer = null
    this.#stopping.abort()
    await Promise.allSettled(this.#active.values())
  }

  /**
   * An operation stopped moving (finished, rejected or cancelled): let a
   * runbook waiting on it (M14) move on. Loaded lazily, as runbooks start
   * operations themselves.
   */
  async #emitSettled(op: Operation) {
    try {
      const { onOperationSettled } = await import('#services/runbooks')
      await onOperationSettled(op)
    } catch (error) {
      logger.error({ err: error, operation: op.id }, 'runbook could not move on')
    }
  }

  notify() {
    if (this.#timer) setImmediate(() => void this.tick())
  }

  /** Claim and start due operations. Returns how many were started. */
  async tick(): Promise<number> {
    if (this.#ticking) return 0
    this.#ticking = true
    try {
      const free = this.concurrency - this.#active.size
      if (free <= 0) return 0
      const now = DateTime.now().toSQL({ includeOffset: false })
      const due = await Operation.query()
        .where('status', 'queued')
        .where((q) => q.whereNull('run_after').orWhere('run_after', '<=', now!))
        .orderBy('created_at', 'asc')
        .limit(free)
      let started = 0
      for (const op of due) {
        if (this.#active.has(op.id) || !(await this.#claim(op))) continue
        const run = this.#execute(op).finally(() => this.#active.delete(op.id))
        this.#active.set(op.id, run)
        started++
      }
      return started
    } catch (error) {
      logger.error({ err: error }, 'operation worker tick failed')
      return 0
    } finally {
      this.#ticking = false
    }
  }

  /** Run until the queue has nothing due. For tests and the CLI. */
  async drain() {
    for (;;) {
      const started = await this.tick()
      await Promise.allSettled(this.#active.values())
      if (!started && !this.#active.size) return
    }
  }

  async #claim(op: Operation) {
    const now = DateTime.now().toSQL({ includeOffset: false })
    const changed = await db
      .from('operations')
      .where('id', op.id)
      .where('status', 'queued')
      .update({ status: 'running', started_at: now, attempts: op.attempts + 1, updated_at: now })
    return affected(changed)
  }

  async #execute(op: Operation) {
    await op.refresh()
    const def = operations.get(op.name)
    const actor = actorOf(op)
    try {
      if (!def) throw new Error(`Operation "${op.name}" is no longer registered`)
      const input = unseal(JSON.parse(op.input))
      const result = await withTimeout(
        def.run(input, {
          operationId: op.id,
          attempt: op.attempts,
          actor,
          signal: this.#stopping.signal,
        }),
        def.timeoutMs ?? 60_000
      )
      let json = JSON.stringify(result ?? null)
      if (json.length > MAX_RESULT) json = JSON.stringify({ truncated: true })
      op.merge({ status: 'succeeded', result: json, error: null, finishedAt: DateTime.now() })
      await op.save()
      await AuditLog.record({
        actor,
        action: 'operation.succeeded',
        outcome: 'success',
        target: target(op),
        meta: { name: op.name, attempt: op.attempts },
      })
    } catch (error) {
      const message = String((error as Error)?.message ?? error).slice(0, 1000)
      const retry = def?.idempotent && op.attempts < op.maxAttempts
      if (retry) {
        const delay = Math.min(60, 2 ** op.attempts) // 2s, 4s, 8s ... capped at 1 minute
        op.merge({
          status: 'queued',
          error: message,
          runAfter: DateTime.now().plus({ seconds: delay }),
        })
      } else {
        op.merge({ status: 'failed', error: message, finishedAt: DateTime.now() })
      }
      await op.save()
      await AuditLog.record({
        actor,
        action: retry ? 'operation.retrying' : 'operation.failed',
        outcome: 'failure',
        target: target(op),
        meta: { name: op.name, attempt: op.attempts, error: message },
      })
    }
    if (op.status !== 'queued') await this.#emitSettled(op)
  }
}

function affected(result: unknown): boolean {
  const n = Array.isArray(result) ? result[0] : result
  return Number(n) > 0
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout
  return Promise.race([
    promise,
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`Timed out after ${Math.round(ms / 1000)}s`)), ms)
    }),
  ]).finally(() => clearTimeout(timer))
}

/** One engine per process. */
const engine = new OperationEngine()
export default engine
