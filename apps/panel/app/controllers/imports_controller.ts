import { errors as vineErrors } from '@vinejs/vine'
import type { HttpContext } from '@adonisjs/core/http'
import Server from '#models/server'
import Customer from '#models/customer'
import { hasRole } from '#app/access'
import { operations } from '#app/operations/index'
import { OperationError } from '#app/operations/errors'
import { denyRequest } from '#app/operations/policy'
import engine from '#services/operation_engine'
import { actorFrom } from '#services/actor'

/**
 * Imports from Vercel and Netlify (M18). Finding projects runs
 * import.preview and answers as JSON, so the token stays in the page and is
 * never put in a URL or a session; importing runs import.run.
 */
export default class ImportsController {
  async index(ctx: HttpContext) {
    const actor = actorFrom(ctx)
    const run = operations.get('import.run')
    const admin = hasRole(actor.role, 'admin')
    const servers = await Server.query().orderBy('name')
    const customers = admin ? await Customer.query().orderBy('name') : []
    return ctx.inertia.render('imports/index', {
      servers: servers
        .filter((s) => s.status === 'online' || s.status === 'offline')
        .map((s) => ({ id: s.id, name: s.name })),
      customers: customers
        .filter((c) => c.status === 'active')
        .map((c) => ({ id: c.id, name: c.name })),
      canImport: !!run && denyRequest(run, actor) === null,
      isAdmin: admin,
    })
  }

  async preview(ctx: HttpContext) {
    const body = ctx.request.only(['provider', 'token', 'teamId'])
    const input: Record<string, unknown> = { provider: body.provider, token: body.token }
    if (body.teamId) input.teamId = body.teamId
    try {
      const { operation } = await engine.request('import.preview', input, actorFrom(ctx))
      const done = await engine.settle(operation.id, 120_000)
      if (done.status === 'succeeded') return JSON.parse(done.result ?? '{}')
      if (done.status === 'failed') return ctx.response.badRequest({ error: done.error })
      return ctx.response.badRequest({ error: 'Still looking; see Operations for the result' })
    } catch (error) {
      if (error instanceof vineErrors.E_VALIDATION_ERROR) {
        return ctx.response.badRequest({ error: 'Choose a provider and paste a token' })
      }
      if (error instanceof OperationError) return ctx.response.badRequest({ error: error.message })
      throw error
    }
  }
}
