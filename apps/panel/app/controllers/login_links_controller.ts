import type { HttpContext } from '@adonisjs/core/http'
import { DateTime } from 'luxon'
import LoginLink from '#models/login_link'
import User from '#models/user'
import { audit } from '#services/audit_log'
import { consumeLoginLink, hashToken } from '#services/billing'
import { completeSignIn, holdForMfa } from '#services/sign_in'

const INVALID =
  'This sign-in link is invalid or has expired. Open it again from your billing account.'

/**
 * One-click sign-in from a billing system (M17 part 4). The link opens a page
 * with a button, and only pressing it (a POST) uses the link, so mail and chat
 * link previews cannot spend it. Two-factor still applies.
 */
export default class LoginLinksController {
  async show(ctx: HttpContext) {
    const { params, inertia, response, session } = ctx
    const link = await LoginLink.query()
      .where('token_hash', hashToken(String(params.token)))
      .whereNull('used_at')
      .where('expires_at', '>', DateTime.now().toSQL()!)
      .first()
    const user = link ? await User.find(link.userId) : null
    if (!user) {
      session.flash('error', INVALID)
      return response.redirect().toRoute('session.create')
    }
    ctx.brandOwner = { customerId: user.customerId, resellerId: user.resellerId }
    return inertia.render('auth/link', { token: params.token, email: user.email })
  }

  async store(ctx: HttpContext) {
    const { params, response, session } = ctx
    const user = await consumeLoginLink(String(params.token))
    if (!user) {
      await audit(ctx, 'auth.login', { outcome: 'failure', meta: { method: 'billing_link' } })
      session.flash('error', INVALID)
      return response.redirect().toRoute('session.create')
    }
    if (user.mfaEnabled) {
      holdForMfa(session, user, 'billing_link')
      return response.redirect().toRoute('mfa.challenge')
    }
    await completeSignIn(user, ctx, 'billing_link')
    return response.redirect().toRoute(user.homeRoute)
  }
}
