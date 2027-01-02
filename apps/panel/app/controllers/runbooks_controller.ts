import User from '#models/user'
import Runbook from '#models/runbook'
import RunbookRun from '#models/runbook_run'
import AlertRule from '#models/alert_rule'
import { actorFrom } from '#services/actor'
import { nextRun } from '#services/cron'
import { PLACEHOLDERS, type Trigger } from '#services/runbook_steps'
import { describe, operations } from '#app/operations/index'
import { denyRequest } from '#app/operations/policy'
import type { Json } from '#app/operations/present'
import type { HttpContext } from '@adonisjs/core/http'

/** Runbooks (M14): steps of operations, run by hand, on a schedule or on an alert. */
export default class RunbooksController {
  async index(ctx: HttpContext) {
    const me = ctx.auth.getUserOrFail()
    const actor = actorFrom(ctx)
    const runbooks = await Runbook.query().orderBy('name')
    const runs = await RunbookRun.query().orderBy('started_at', 'desc').limit(30)
    const agents = await User.query()
      .where('kind', 'agent')
      .whereNull('disabled_at')
      .orderBy('full_name')
    const accounts = new Map<number, string>([[me.id, me.fullName ?? me.email]])
    for (const a of agents) accounts.set(a.id, a.fullName ?? 'Agent')
    const others = await User.query().whereIn(
      'id',
      runbooks.map((r) => r.runAsId).filter((id) => !accounts.has(id))
    )
    for (const u of others) accounts.set(u.id, u.fullName ?? u.email)
    const rules = await AlertRule.query().orderBy('name')
    const names = new Map(runbooks.map((r) => [r.id, r.name]))

    return ctx.inertia.render('runbooks/index', {
      runbooks: runbooks.map((r) => ({
        id: r.id,
        name: r.name,
        description: r.description,
        runAsId: r.runAsId,
        runAs: accounts.get(r.runAsId) ?? 'Unknown',
        steps: r.stepList.map((s) => ({
          operation: s.operation,
          title: operations.get(s.operation)?.title ?? s.operation,
          input: s.input as Record<string, Json>,
        })),
        trigger: r.trigger as Trigger,
        schedule: r.schedule,
        nextRunAt:
          r.trigger === 'schedule' && r.schedule && r.enabled
            ? (nextRun(r.schedule)?.toISOString() ?? null)
            : null,
        alertRuleId: r.alertRuleId,
        cooldownMinutes: r.cooldownMinutes,
        enabled: r.enabled,
        lastRunAt: r.lastRunAt?.toISO() ?? null,
      })),
      runs: runs.map((run) => ({
        id: run.id,
        runbookId: run.runbookId,
        runbook: names.get(run.runbookId) ?? 'Deleted runbook',
        trigger: run.trigger,
        status: run.status,
        step: run.step,
        operationIds: run.operations,
        error: run.error,
        startedAt: run.startedAt.toISO()!,
        finishedAt: run.finishedAt?.toISO() ?? null,
      })),
      accounts: [
        { id: me.id, name: `${me.fullName ?? me.email} (you)`, kind: 'human' },
        ...agents.map((a) => ({ id: a.id, name: a.fullName ?? 'Agent', kind: 'agent' })),
      ],
      alertRules: rules.map((r) => ({ id: r.id, name: r.name, event: r.event })),
      catalog: operations
        .all()
        .filter((d) => !d.name.startsWith('runbook.') && denyRequest(d, actor) === null)
        .map(describe),
      placeholders: [...PLACEHOLDERS],
    })
  }
}
