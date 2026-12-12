import User from '#models/user'
import { grantableScopes, scopes } from '#app/access'
import { tokenValidator } from '#validators/user'
import type { HttpContext } from '@adonisjs/core/http'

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
  async index({ inertia, auth }: HttpContext) {
    const me = auth.getUserOrFail()
    const tokens = await User.accessTokens.all(me)
    return inertia.render('settings/tokens', {
      tokens: tokens.map(presentToken),
      grantable: grantableScopes(me.role),
      scopes,
    })
  }

  async store({ auth, request, response, session }: HttpContext) {
    const me = auth.getUserOrFail()
    const { name, scopes: wanted, expiresInDays } = await request.validateUsing(tokenValidator)
    const allowed = grantableScopes(me.role)
    if (wanted.some((s) => !allowed.includes(s))) return response.forbidden()
    const token = await User.accessTokens.create(me, wanted, {
      name,
      expiresIn: `${expiresInDays} days`,
    })
    session.flash('newToken', token.value!.release())
    session.flash('success', 'Token created. Copy it now: it will not be shown again.')
    return response.redirect().back()
  }

  async destroy({ auth, params, response, session }: HttpContext) {
    await User.accessTokens.delete(auth.getUserOrFail(), params.id)
    session.flash('success', 'Token revoked')
    return response.redirect().back()
  }
}
