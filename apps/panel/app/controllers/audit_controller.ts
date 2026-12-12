import AuditEvent from '#models/audit_event'
import engine from '#services/operation_engine'
import { actorFrom } from '#services/actor'
import type { Json } from '#app/operations/present'
import type { HttpContext } from '@adonisjs/core/http'

/** Tamper-evident audit trail (admins). */
export default class AuditController {
  async index(ctx: HttpContext) {
    const { inertia, request } = ctx
    const page = Math.max(1, Number(request.input('page', 1)) || 1)
    const action = String(request.input('action', '')).slice(0, 100)
    const query = AuditEvent.query().orderBy('id', 'desc')
    if (action) query.where('action', 'like', `${action.replace(/[%_\\]/g, '')}%`)
    const list = await query.paginate(page, 50)
    return inertia.render('operations/audit', {
      events: list.all().map((e) => ({
        id: e.id,
        at: Number(e.at),
        actorKind: e.actorKind,
        actorName: e.actorName,
        via: e.via,
        action: e.action,
        target: e.target,
        outcome: e.outcome,
        ip: e.ip,
        meta: (e.meta ? JSON.parse(e.meta) : null) as Record<string, Json> | null,
        hash: e.hash.slice(0, 12),
      })),
      meta: { page: list.currentPage, lastPage: list.lastPage, total: list.total },
      action,
    })
  }

  /** Verification runs as an operation, so it is itself audited. */
  async verify(ctx: HttpContext) {
    const { response } = ctx
    const { operation } = await engine.request('audit.verify', {}, actorFrom(ctx))
    return response.redirect().toRoute('operations.show', { id: operation.id })
  }
}
