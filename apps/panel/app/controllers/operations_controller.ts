import User from '#models/user'
import Server from '#models/server'
import Operation, { operationStatuses } from '#models/operation'
import AuditEvent from '#models/audit_event'
import engine from '#services/operation_engine'
import { actorFrom } from '#services/actor'
import { describe, operations } from '#app/operations/index'
import { denyDecision, denyRequest } from '#app/operations/policy'
import { presentOperation } from '#app/operations/present'
import { decisionValidator, operationRequestValidator } from '#validators/operation'
import type { HttpContext } from '@adonisjs/core/http'

const PER_PAGE = 25

/** Operations centre: request, approve and follow every change. */
export default class OperationsController {
  async index(ctx: HttpContext) {
    const { inertia, request } = ctx
    const actor = actorFrom(ctx)
    const status = String(request.input('status', ''))
    const page = Math.max(1, Number(request.input('page', 1)) || 1)

    const query = Operation.query().orderBy('created_at', 'desc')
    if ((operationStatuses as readonly string[]).includes(status)) query.where('status', status)
    const list = await query.paginate(page, PER_PAGE)
    const waiting = await Operation.query().where('status', 'awaiting_approval').count('* as total')
    const servers = await Server.query()
      .whereNotNull('enrolled_at')
      .whereNull('disabled_at')
      .orderBy('name')
      .select('id', 'name')

    return inertia.render('operations/index', {
      operations: list.all().map(presentOperation),
      meta: { page: list.currentPage, lastPage: list.lastPage, total: list.total },
      status,
      awaitingApproval: Number(waiting[0].$extras.total),
      servers: servers.map((s) => ({ id: s.id, name: s.name })),
      catalog: operations
        .all()
        .filter((d) => denyRequest(d, actor) === null)
        .map(describe),
    })
  }

  async show(ctx: HttpContext) {
    const { inertia, params } = ctx
    const actor = actorFrom(ctx)
    const op = await Operation.findOrFail(params.id)
    const def = operations.get(op.name)
    const admins = await User.query()
      .where('kind', 'human')
      .whereIn('role', ['owner', 'admin'])
      .whereNull('disabled_at')
      .count('* as total')
    const decider = op.decidedById ? await User.find(op.decidedById) : null
    const events = await AuditEvent.query()
      .where('target', `operation:${op.id}`)
      .orderBy('id', 'asc')
      .limit(100)

    return inertia.render('operations/show', {
      operation: presentOperation(op),
      definition: def ? describe(def) : null,
      decidedBy: decider ? (decider.fullName ?? decider.email) : null,
      canDecide:
        op.status === 'awaiting_approval' &&
        !!def &&
        denyDecision(
          def,
          op.actorId,
          actor,
          Number(admins[0].$extras.total),
          op.connectionId !== null
        ) === null,
      canCancel:
        ['awaiting_approval', 'queued', 'needs_recovery'].includes(op.status) &&
        (op.actorId === actor.id || ['owner', 'admin'].includes(actor.role)),
      events: events.map((e) => ({
        id: e.id,
        at: Number(e.at),
        action: e.action,
        outcome: e.outcome,
        actorName: e.actorName,
        actorKind: e.actorKind,
      })),
    })
  }

  async store(ctx: HttpContext) {
    const { request, response, session } = ctx
    const { name, input } = await request.validateUsing(operationRequestValidator)
    const { operation } = await engine.request(name, input ?? {}, actorFrom(ctx))
    session.flash(
      'success',
      operation.status === 'awaiting_approval'
        ? 'Requested. It runs once another admin approves it.'
        : 'Operation queued'
    )
    const user = ctx.auth.user
    const route = user?.isCustomer
      ? 'portal.operations.show'
      : user?.isReseller
        ? 'reseller.operations.show'
        : 'operations.show'
    return response.redirect().toRoute(route, { id: operation.id })
  }

  async approve(ctx: HttpContext) {
    const { params, request, response, session } = ctx
    const { note } = await request.validateUsing(decisionValidator)
    await engine.decide(params.id, actorFrom(ctx), true, note)
    session.flash('success', 'Approved. The operation is queued.')
    return response.redirect().back()
  }

  async reject(ctx: HttpContext) {
    const { params, request, response, session } = ctx
    const { note } = await request.validateUsing(decisionValidator)
    await engine.decide(params.id, actorFrom(ctx), false, note)
    session.flash('success', 'Rejected')
    return response.redirect().back()
  }

  async cancel(ctx: HttpContext) {
    const { params, response, session } = ctx
    await engine.cancel(params.id, actorFrom(ctx))
    session.flash('success', 'Cancelled')
    return response.redirect().back()
  }
}
