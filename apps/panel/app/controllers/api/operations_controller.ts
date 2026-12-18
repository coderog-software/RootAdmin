import Operation, { operationStatuses } from '#models/operation'
import engine from '#services/operation_engine'
import { actorFrom } from '#services/actor'
import { describe, operations } from '#app/operations/index'
import { denyRequest } from '#app/operations/policy'
import { presentOperation } from '#app/operations/present'
import { idempotencyKey, operationRequestValidator } from '#validators/operation'
import type { HttpContext } from '@adonisjs/core/http'

const MAX_WAIT_SECONDS = 30

/**
 * REST API for operations. The MCP server (M5) exposes the same catalog
 * as tools and calls the same engine.
 */
export default class ApiOperationsController {
  /** GET /api/v1/operations/catalog: what this token may request. */
  async catalog(ctx: HttpContext) {
    const actor = actorFrom(ctx)
    return {
      data: operations
        .all()
        .filter((d) => denyRequest(d, actor) === null)
        .map(describe),
    }
  }

  /** GET /api/v1/operations (operations:read) */
  async index({ request }: HttpContext) {
    const status = String(request.input('status', ''))
    const limit = Math.min(100, Math.max(1, Number(request.input('limit', 25)) || 25))
    const query = Operation.query().orderBy('created_at', 'desc').limit(limit)
    if ((operationStatuses as readonly string[]).includes(status)) query.where('status', status)
    const rows = await query
    return { data: rows.map(presentOperation) }
  }

  /**
   * POST /api/v1/operations  { name, input }  with optional Idempotency-Key header.
   * `?wait=N` (seconds, up to 30) holds the answer until the operation finishes
   * or needs a person, for clients such as billing systems that want one round trip.
   */
  async store(ctx: HttpContext) {
    const { request, response } = ctx
    const header = request.header('idempotency-key')
    const key = idempotencyKey(header)
    if (header && !key) {
      return response.unprocessableEntity({
        error: 'Idempotency-Key must be 8-128 of [A-Za-z0-9_.:-]',
      })
    }
    const { name, input } = await request.validateUsing(operationRequestValidator)
    const { operation, replayed } = await engine.request(name, input ?? {}, actorFrom(ctx), {
      idempotencyKey: key,
    })
    const wait = Math.min(MAX_WAIT_SECONDS, Math.max(0, Number(request.qs().wait) || 0))
    const op = wait > 0 ? await engine.settle(operation.id, wait * 1000) : operation
    return response.status(replayed ? 200 : 202).send({ data: presentOperation(op) })
  }

  /** GET /api/v1/operations/:id: own operations, or any with operations:read. */
  async show(ctx: HttpContext) {
    const op = await Operation.find(ctx.params.id)
    const user = ctx.auth.use('api').getUserOrFail()
    if (!op || (op.actorId !== user.id && !user.currentAccessToken.allows('operations:read'))) {
      return ctx.response.notFound({ error: 'Operation not found' })
    }
    return { data: presentOperation(op) }
  }

  /** POST /api/v1/operations/:id/cancel */
  async cancel(ctx: HttpContext) {
    const op = await engine.cancel(ctx.params.id, actorFrom(ctx))
    return { data: presentOperation(op) }
  }
}
