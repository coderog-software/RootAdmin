import type { HttpContext } from '@adonisjs/core/http'
import type User from '#models/user'
import type { AccessToken } from '@adonisjs/auth/access_tokens'

export const vias = ['ui', 'api', 'mcp', 'cli', 'system'] as const
export type Via = (typeof vias)[number]

/**
 * Who is acting. Every operation and audit event carries one, so an action
 * by a person, an API token or an AI agent is always told apart.
 */
export interface Actor {
  id: number | null
  kind: 'human' | 'agent' | 'system' | 'anonymous'
  name: string | null
  role: string
  via: Via
  ip: string | null
  /** Set for a hosting customer's person (M17): what they may touch is limited to it. */
  customerId?: string | null
  /** Set for a reseller's person (M17): only that reseller's customers and packages. */
  resellerId?: string | null
  /** Present for token requests: the scopes the token carries. */
  scopes?: string[]
  /** Set for an app a person connected over MCP (ADR 0052): it is them, but not their click. */
  connectionId?: string
}

export function actorFromUser(user: User, via: Via, ip: string | null = null): Actor {
  // Set only when the user was authenticated by an API token.
  const scopes = (user as { currentAccessToken?: AccessToken }).currentAccessToken?.abilities
  return {
    id: user.id,
    kind: user.isAgent ? 'agent' : 'human',
    name: user.fullName ?? user.email,
    role: user.role,
    via,
    ip,
    ...(user.customerId ? { customerId: user.customerId } : {}),
    ...(user.resellerId ? { resellerId: user.resellerId } : {}),
    ...(via === 'ui' || !scopes ? {} : { scopes }),
  }
}

/** The signed-in person (web) or token holder (API) of this request. */
export function actorFrom(ctx: HttpContext): Actor {
  const ip = ctx.request.ip()
  const apiUser = ctx.auth.use('api').user
  if (apiUser) return actorFromUser(apiUser, 'api', ip)
  const webUser = ctx.auth.use('web').user
  if (webUser) return actorFromUser(webUser, 'ui', ip)
  return { id: null, kind: 'anonymous', name: null, role: 'none', via: 'ui', ip }
}

export const systemActor: Actor = {
  id: null,
  kind: 'system',
  name: 'RootAdmin',
  role: 'owner',
  via: 'system',
  ip: null,
}
