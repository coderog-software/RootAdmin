import type { HttpContext } from '@adonisjs/core/http'
import type { NextFn } from '@adonisjs/core/types/http'
import Server from '#models/server'
import { mtlsRequired, peerCert, type ClientCert } from '#services/agent_tls'

declare module '@adonisjs/core/http' {
  interface HttpContext {
    server?: Server
    /** The client certificate of this connection, when it came in over mutual TLS. */
    agentCert?: ClientCert | null
  }
}

/** The route a token-only agent may still use to register its certificate. */
const REGISTER = '/agent/v1/mtls'

/**
 * Server agents authenticate with their own credential, never a user token.
 * Once a server has a pinned client certificate (M15 part 6), the credential
 * only works over the mutual TLS listener with that certificate.
 */
export default class AgentAuthMiddleware {
  async handle(ctx: HttpContext, next: NextFn) {
    const header = ctx.request.header('authorization') ?? ''
    const token = header.startsWith('Bearer ') ? header.slice(7).trim() : ''
    const server = token ? await Server.findByAgentToken(token) : null
    if (!server) return ctx.response.unauthorized({ error: 'Invalid agent credential' })

    const cert = peerCert(ctx.request.request.socket)
    if (server.agentCertPin) {
      if (cert?.pin !== server.agentCertPin) {
        return ctx.response.forbidden({
          error: 'This server must connect over mutual TLS with its client certificate',
        })
      }
    } else if (!cert && ctx.request.url() !== REGISTER && (await mtlsRequired())) {
      return ctx.response.forbidden({
        error: 'Mutual TLS is required: update the agent so it registers a client certificate',
      })
    }
    ctx.server = server
    ctx.agentCert = cert
    return next()
  }
}
