import User from '#models/user'
import Operation from '#models/operation'
import { actorFrom } from '#services/actor'
import { operations } from '#app/operations/index'
import { denyDecision } from '#app/operations/policy'
import { presentOperation } from '#app/operations/present'
import type { HttpContext } from '@adonisjs/core/http'

/** Approvals inbox (M14): every request waiting for a person, in one place. */
export default class ApprovalsController {
  async index(ctx: HttpContext) {
    const actor = actorFrom(ctx)
    const admins = await User.query()
      .where('kind', 'human')
      .whereIn('role', ['owner', 'admin'])
      .whereNull('disabled_at')
      .count('* as total')
    const activeAdmins = Number(admins[0].$extras.total)
    const waiting = await Operation.query()
      .where('status', 'awaiting_approval')
      .orderBy('created_at', 'asc')
      .limit(100)
    const decided = await Operation.query()
      .where('requires_approval', true)
      .whereNotNull('decided_at')
      .orderBy('decided_at', 'desc')
      .limit(20)
    const deciders = await User.query().whereIn(
      'id',
      decided.flatMap((o) => (o.decidedById ? [o.decidedById] : []))
    )
    const nameOf = new Map(deciders.map((u) => [u.id, u.fullName ?? u.email]))
    const title = (name: string) => operations.get(name)?.title ?? name

    return ctx.inertia.render('approvals/index', {
      waiting: waiting.map((op) => {
        const def = operations.get(op.name)
        return {
          ...presentOperation(op),
          title: title(op.name),
          canDecide: !!def && denyDecision(def, op.actorId, actor, activeAdmins) === null,
          why: !def
            ? 'Unknown operation'
            : (denyDecision(def, op.actorId, actor, activeAdmins) ?? null),
        }
      }),
      decided: decided.map((op) => ({
        ...presentOperation(op),
        title: title(op.name),
        decidedBy: op.decidedById ? (nameOf.get(op.decidedById) ?? null) : null,
      })),
    })
  }
}
