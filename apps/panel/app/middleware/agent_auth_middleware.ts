import type { HttpContext } from '@adonisjs/core/http'
import type { NextFn } from '@adonisjs/core/types/http'
import Server from '#models/server'

declare module '@adonisjs/core/http' {
  interface HttpContext {
    server?: Server
  }
}

/** Server agents authenticate with their own credential, never a user token. */
export default class AgentAuthMiddleware {
  async handle(ctx: HttpContext, next: NextFn) {
    const header = ctx.request.header('authorization') ?? ''
    const token = header.startsWith('Bearer ') ? header.slice(7).trim() : ''
    const server = token ? await Server.findByAgentToken(token) : null
    if (!server) return ctx.response.unauthorized({ error: 'Invalid agent credential' })
    ctx.server = server
    return next()
  }
}
