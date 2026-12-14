import User from '#models/user'
import { loginValidator, mfaCodeValidator } from '#validators/user'
import MfaService from '#services/mfa_service'
import type { HttpContext } from '@adonisjs/core/http'
import { errors } from '@adonisjs/auth'
import { audit } from '#services/audit_log'
import { actorFromUser } from '#services/actor'
import { PENDING_KEY, completeSignIn, holdForMfa } from '#services/sign_in'
import { publicSsoConfig, ssoConfig } from '#services/oidc'

const PENDING_TTL_MS = 5 * 60 * 1000

export default class SessionController {
  async create({ inertia, response }: HttpContext) {
    if (!(await User.query().first())) return response.redirect().toRoute('setup.create')
    const sso = await ssoConfig()
    return inertia.render('auth/login', {
      sso: sso.enabled ? { label: publicSsoConfig(sso).label, enforce: sso.enforce } : null,
    })
  }

  async store(ctx: HttpContext) {
    const { request, response, session } = ctx
    const { email, password } = await request.validateUsing(loginValidator)
    let user: User
    try {
      // verifyCredentials hashes even for unknown emails, so timing does not reveal accounts.
      user = await User.verifyCredentials(email, password)
      if (!user.canSignIn) throw new errors.E_INVALID_CREDENTIALS('Invalid user credentials')
    } catch (error) {
      await audit(ctx, 'auth.login', { outcome: 'failure', meta: { email } })
      throw error
    }

    // With single sign-on enforced, only owners keep a password way in (break-glass).
    const sso = await ssoConfig()
    // Customers (M17) are not in the provider's directory, so they keep their password.
    if (sso.enabled && sso.enforce && user.role !== 'owner' && !user.isCustomer) {
      await audit(ctx, 'auth.login', {
        outcome: 'failure',
        actor: actorFromUser(user, 'ui', request.ip()),
        meta: { reason: 'sso_enforced' },
      })
      session.flashInputErrors({ email: `Use ${sso.label} to sign in.` })
      return response.redirect().back()
    }

    if (user.mfaEnabled) {
      // Password is correct; hold the sign-in until the second factor is checked.
      holdForMfa(session, user, 'password')
      return response.redirect().toRoute('mfa.challenge')
    }
    await completeSignIn(user, ctx, 'password')
    return response.redirect().toRoute(user.isCustomer ? 'portal.index' : 'overview')
  }

  async challenge({ inertia, session, response }: HttpContext) {
    if (!this.#pending(session)) return response.redirect().toRoute('session.create')
    return inertia.render('auth/mfa', {})
  }

  async verify(ctx: HttpContext) {
    const { request, session, response } = ctx
    const pending = this.#pending(session)
    if (!pending) return response.redirect().toRoute('session.create')

    const { code } = await request.validateUsing(mfaCodeValidator)
    const user = await User.find(pending.id)
    if (!user || !user.canSignIn || !(await MfaService.verify(user, code))) {
      await audit(ctx, 'auth.mfa', {
        outcome: 'failure',
        actor: user ? actorFromUser(user, 'ui', request.ip()) : undefined,
      })
      session.flashInputErrors({
        code: 'That code is not valid. Try again or use a recovery code.',
      })
      return response.redirect().back()
    }
    session.forget(PENDING_KEY)
    await completeSignIn(user, ctx, pending.method ?? 'password')
    return response.redirect().toRoute(user.isCustomer ? 'portal.index' : 'overview')
  }

  async destroy(ctx: HttpContext) {
    const { auth, response, session } = ctx
    await audit(ctx, 'auth.logout')
    await auth.use('web').logout()
    session.clear()
    return response.redirect().toRoute('session.create')
  }

  #pending(session: HttpContext['session']): { id: number; at: number; method?: string } | null {
    const p = session.get(PENDING_KEY)
    if (!p || typeof p.id !== 'number' || Date.now() - p.at > PENDING_TTL_MS) return null
    return p
  }
}
