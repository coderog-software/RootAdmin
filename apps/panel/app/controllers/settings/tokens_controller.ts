import User from '#models/user'
import { grantableScopes, scopes } from '#app/access'
import { tokenValidator } from '#validators/user'
import type { HttpContext } from '@adonisjs/core/http'
import { audit } from '#services/audit_log'

export function presentToken(t: Awaited<ReturnType<typeof User.accessTokens.all>>[number]) {
  return {
    id: String(t.identifier),
    name: t.name,
    scopes: t.abilities,
    createdAt: t.createdAt.toISOString(),
    lastUsedAt: t.lastUsedAt?.toISOString() ?? null,
    expiresAt: t.expiresAt?.toISOString() ?? null,
  }
}

/** Personal API tokens. A token can never exceed its owner's role. */
export default class TokensController {
  async index(ctx: HttpContext) {
    const { inertia, auth } = ctx
    const me = auth.getUserOrFail()
    const tokens = await User.accessTokens.all(me)
    return inertia.render('settings/tokens', {
      tokens: tokens.map(presentToken),
      grantable: grantableScopes(me.role),
      scopes,
    })
  }

  async store(ctx: HttpContext) {
    const { auth, request, response, session } = ctx
    const me = auth.getUserOrFail()
    const { name, scopes: wanted, expiresInDays } = await request.validateUsing(tokenValidator)
    const allowed = grantableScopes(me.role)
    if (wanted.some((s) => !allowed.includes(s))) return response.forbidden()
    const token = await User.accessTokens.create(me, wanted, {
      name,
      expiresIn: `${expiresInDays} days`,
    })
    await audit(ctx, 'token.created', {
      target: `token:${token.identifier}`,
      meta: { name, scopes: wanted, expiresInDays },
    })
    session.flash('newToken', token.value!.release())
    session.flash('success', 'Token created. Copy it now: it will not be shown again.')
    return response.redirect().back()
  }

  async destroy(ctx: HttpContext) {
    const { auth, params, response, session } = ctx
    await User.accessTokens.delete(auth.getUserOrFail(), params.id)
    await audit(ctx, 'token.revoked', { target: `token:${params.id}` })
    session.flash('success', 'Token revoked')
    return response.redirect().back()
  }
}
