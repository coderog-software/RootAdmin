import { randomUUID } from 'node:crypto'
import type { HttpContext } from '@adonisjs/core/http'
import type User from '#models/user'
import { audit } from '#services/audit_log'
import { actorFromUser } from '#services/actor'
import { oauthDecisionValidator } from '#validators/oauth'
import {
  type AuthorizationRequest,
  RefusedRequest,
  TokenError,
  UntrustedRequest,
  allow,
  answerUrl,
  authorizationServerMetadata,
  connectionActorName,
  exchange,
  isLoopback,
  levelsFor,
  protectedResourceMetadata,
  readAuthorization,
} from '#services/oauth'

const PENDING = 'oauth_pending'
const TTL_MS = 10 * 60 * 1000
type Pending = AuthorizationRequest & { id: string; at: number }

/** Browser sign-in for MCP clients (ADR 0052). */
export default class OauthController {
  async resourceMetadata({ response }: HttpContext) {
    response.header('Cache-Control', 'public, max-age=300')
    return protectedResourceMetadata()
  }

  async serverMetadata({ response }: HttpContext) {
    response.header('Cache-Control', 'public, max-age=300')
    return authorizationServerMetadata()
  }

  /** GET /oauth/consent: who is asking, and what they may do. Always asked, never remembered. */
  async show(ctx: HttpContext) {
    const { auth, inertia, request, session } = ctx
    const me = auth.getUserOrFail()
    let asked: AuthorizationRequest
    try {
      asked = await readAuthorization(request.qs())
    } catch (error) {
      if (error instanceof RefusedRequest) {
        return this.#leave(
          ctx,
          answerUrl(error.redirectUri, {
            error: error.code,
            error_description: error.message,
            state: error.state,
          })
        )
      }
      if (error instanceof UntrustedRequest) {
        return inertia.render('oauth/invalid', { reason: error.message })
      }
      throw error
    }
    const pending: Pending = { ...asked, id: randomUUID(), at: Date.now() }
    session.put(PENDING, pending)
    return inertia.render('oauth/consent', {
      id: pending.id,
      app: asked.client.name,
      publisher: new URL(asked.client.id).hostname,
      returnsTo: new URL(asked.redirectUri).host,
      local: isLoopback(asked.redirectUri),
      levels: levelsFor(me.role),
      account: me.email,
      role: me.role,
    })
  }

  /** POST /oauth/consent: Allow or Cancel. */
  async decide(ctx: HttpContext) {
    const { auth, inertia, request, session } = ctx
    const me = auth.getUserOrFail()
    const { id, decision, level } = await request.validateUsing(oauthDecisionValidator)
    const pending = session.get(PENDING) as Pending | undefined
    if (!pending || pending.id !== id || Date.now() - pending.at > TTL_MS) {
      return inertia.render('oauth/invalid', {
        reason: 'This request expired. Start again from the app.',
      })
    }
    session.forget(PENDING)
    const meta = { app: pending.client.name, client: pending.client.id }
    if (decision !== 'allow' || !level || !levelsFor(me.role).includes(level)) {
      await audit(ctx, 'mcp.connection.refused', { meta })
      return this.#leave(
        ctx,
        answerUrl(pending.redirectUri, { error: 'access_denied', state: pending.state })
      )
    }
    const { connection, code } = await allow(me, pending, level)
    await audit(ctx, 'mcp.connection.allowed', {
      target: `connection:${connection.id}`,
      meta: { ...meta, level },
    })
    return this.#leave(ctx, answerUrl(pending.redirectUri, { code, state: pending.state }))
  }

  /** POST /oauth/token. */
  async token(ctx: HttpContext) {
    const { request, response } = ctx
    response.header('Cache-Control', 'no-store')
    try {
      const type = request.header('content-type') ?? ''
      if (!type.startsWith('application/x-www-form-urlencoded')) {
        throw new TokenError('invalid_request', 'Send application/x-www-form-urlencoded')
      }
      const ip = request.ip()
      const actor = (user: User, name: string) => ({ ...actorFromUser(user, 'mcp', ip), name })
      const answer = await exchange(request.body(), (c, user) =>
        audit(ctx, 'mcp.connection.ended', {
          outcome: 'failure',
          target: `connection:${c.id}`,
          ...(user ? { actor: actor(user, connectionActorName(user, c)) } : {}),
          meta: { app: c.clientName, reason: 'a used sign-in token was sent again' },
        })
      )
      if (answer.started) {
        const { user, connection } = answer
        await audit(ctx, 'mcp.connection.started', {
          target: `connection:${connection.id}`,
          actor: actor(user, connectionActorName(user, connection)),
          meta: { app: connection.clientName, level: connection.level },
        })
      }
      return answer.body
    } catch (error) {
      if (!(error instanceof TokenError)) throw error
      return response.badRequest({ error: error.code, error_description: error.message })
    }
  }

  /** To the app: Inertia requests need a full page visit, not a fetched redirect. */
  #leave({ request, response, inertia }: HttpContext, url: string) {
    if (request.header('x-inertia')) return inertia.location(url)
    return response.redirect().withQs(false).toPath(url)
  }
}
