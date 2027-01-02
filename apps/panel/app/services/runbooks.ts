import { DateTime } from 'luxon'
import { errors as vineErrors } from '@vinejs/vine'
import db from '@adonisjs/lucid/services/db'
import logger from '@adonisjs/core/services/logger'
import Operation from '#models/operation'
import Runbook, { type RunbookStep } from '#models/runbook'
import RunbookRun from '#models/runbook_run'
import User from '#models/user'
import engine from '#services/operation_engine'
import { actorFromUser } from '#services/actor'
import { cronMatches, parseCron } from '#services/cron'
import { OperationError } from '#app/operations/errors'
import { type RunContext, type Trigger, fill } from '#services/runbook_steps'

export * from '#services/runbook_steps'

/**
 * Runbooks (M14): a short list of operations that run one after another, as
 * the runbook's principal (the admin who saved it, or an AI agent), started
 * by hand, on a schedule, or when an alert rule fires.
 *
 * Each step is an ordinary operation, so policies, approvals and the audit
 * trail all apply. A run moves on when a step's operation settles: the
 * engine calls back, and the scheduler sweeps once a minute in case a
 * callback was missed (for example across a restart).
 */

const DONE = new Set(['succeeded'])
const STOPPED = new Set(['failed', 'rejected', 'cancelled', 'needs_recovery'])

const sql = (d: DateTime) => d.toUTC().toSQL({ includeOffset: false })!
const affected = (r: unknown) => Number(Array.isArray(r) ? r[0] : r) > 0

async function finish(run: RunbookRun, status: 'succeeded' | 'failed', error: string | null) {
  run.merge({ status, error: error?.slice(0, 1000) ?? null, finishedAt: DateTime.now() })
  await run.save()
}

/** Move a run on as far as it can go now. */
export async function advance(run: RunbookRun) {
  if (run.status !== 'running' && run.status !== 'waiting') return run
  const runbook = await Runbook.find(run.runbookId)
  if (!runbook) {
    await finish(run, 'failed', 'The runbook was deleted')
    return run
  }
  const steps: RunbookStep[] = runbook.stepList
  const ids = run.operations
  for (;;) {
    if (run.step >= steps.length) {
      await finish(run, 'succeeded', null)
      return run
    }
    const opId = ids[run.step]
    if (opId) {
      const op = await Operation.find(opId)
      if (!op) {
        await finish(run, 'failed', `Step ${run.step + 1}: its operation is gone`)
        return run
      }
      if (DONE.has(op.status)) {
        run.step++
        await run.save()
        continue
      }
      if (STOPPED.has(op.status)) {
        await finish(
          run,
          'failed',
          `Step ${run.step + 1} (${op.name}) ${op.status}: ${op.error ?? ''}`.trim()
        )
        return run
      }
      const status = op.status === 'awaiting_approval' ? 'waiting' : 'running'
      if (run.status !== status) {
        run.status = status
        await run.save()
      }
      return run
    }
    // Start this step as the runbook's principal.
    const step = steps[run.step]
    const principal = await User.find(runbook.runAsId)
    if (!principal || principal.disabledAt) {
      await finish(run, 'failed', 'The account this runbook runs as is disabled or gone')
      return run
    }
    try {
      const ctx = (run.context ? JSON.parse(run.context) : {}) as RunContext
      const input = fill(step.input, ctx)
      const { operation } = await engine.request(
        step.operation,
        input,
        actorFromUser(principal, 'system')
      )
      ids[run.step] = operation.id
      run.operationIds = JSON.stringify(ids)
      await run.save()
    } catch (error) {
      const message =
        error instanceof vineErrors.E_VALIDATION_ERROR
          ? (error.messages as { message: string }[]).map((m) => m.message).join('; ')
          : error instanceof OperationError || error instanceof Error
            ? error.message
            : String(error)
      await finish(run, 'failed', `Step ${run.step + 1} (${step.operation}): ${message}`)
      return run
    }
  }
}

/** Start a run now. */
export async function startRun(runbook: Runbook, trigger: Trigger, ctx: RunContext = {}) {
  const run = await RunbookRun.create({
    runbookId: runbook.id,
    trigger,
    context: JSON.stringify(ctx),
    status: 'running',
    step: 0,
    operationIds: '[]',
    startedAt: DateTime.now(),
  })
  if (trigger === 'manual') {
    await db
      .from('runbooks')
      .where('id', runbook.id)
      .update({ last_run_at: sql(DateTime.now()) })
  }
  return advance(run)
}

/** An operation settled: move on any run waiting for it. */
export async function onOperationSettled(op: Operation) {
  const runs = await RunbookRun.query()
    .whereIn('status', ['running', 'waiting'])
    .where('operation_ids', 'like', `%"${op.id}"%`)
  for (const run of runs) await advance(run)
}

/** Once a minute: catch up on runs whose callback was missed. */
export async function sweep() {
  const runs = await RunbookRun.query().whereIn('status', ['running', 'waiting']).limit(200)
  for (const run of runs) {
    try {
      await advance(run)
    } catch (error) {
      logger.error({ err: error, run: run.id }, 'runbook run could not advance')
    }
  }
}

/** Is a run of this runbook still going, or did one start within its cooldown? */
async function busy(runbook: Runbook) {
  const active = await RunbookRun.query()
    .where('runbook_id', runbook.id)
    .whereIn('status', ['running', 'waiting'])
    .first()
  if (active) return true
  return (
    !!runbook.lastRunAt &&
    runbook.lastRunAt > DateTime.now().minus({ minutes: runbook.cooldownMinutes })
  )
}

/** Claim a runbook for this moment, so two panel processes never both start it. */
async function claim(runbook: Runbook, notBefore: DateTime, stamp: DateTime) {
  const changed = await db
    .from('runbooks')
    .where('id', runbook.id)
    .where((q) => q.whereNull('last_run_at').orWhere('last_run_at', '<', sql(notBefore)))
    .update({ last_run_at: sql(stamp) })
  return affected(changed)
}

/** Scheduled runbooks due at `minute`. */
export async function runScheduled(minute: Date) {
  let started = 0
  const due = await Runbook.query().where('enabled', true).where('trigger', 'schedule')
  for (const runbook of due) {
    try {
      if (!runbook.schedule || !cronMatches(parseCron(runbook.schedule), minute)) continue
      const at = DateTime.fromJSDate(minute)
      if (!(await claim(runbook, at, at))) continue
      await startRun(runbook, 'schedule', { by: 'schedule' })
      started++
    } catch (error) {
      logger.error({ err: error, runbook: runbook.id }, 'scheduled runbook failed to start')
    }
  }
  return started
}

/** An alert rule fired: start the runbooks that listen to it. */
export async function onAlert(ruleId: string, ctx: RunContext) {
  const listening = await Runbook.query()
    .where('enabled', true)
    .where('trigger', 'alert')
    .where('alert_rule_id', ruleId)
  for (const runbook of listening) {
    try {
      if (await busy(runbook)) continue
      const notBefore = DateTime.now().minus({ minutes: runbook.cooldownMinutes })
      if (!(await claim(runbook, notBefore, DateTime.now()))) continue
      await startRun(runbook, 'alert', ctx)
    } catch (error) {
      logger.error({ err: error, runbook: runbook.id }, 'alert runbook failed to start')
    }
  }
}
