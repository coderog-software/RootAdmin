import { DateTime } from 'luxon'
import User from '#models/user'
import { loginValidator, mfaCodeValidator } from '#validators/user'
import MfaService from '#services/mfa_service'
import type { HttpContext } from '@adonisjs/core/http'
import { errors } from '@adonisjs/auth'

const PENDING_KEY = 'mfa_pending'
const PENDING_TTL_MS = 5 * 60 * 1000

export default class SessionController {
  async create({ inertia, response }: HttpContext) {
    if (!(await User.query().first())) return response.redirect().toRoute('setup.create')
    return inertia.render('auth/login', {})
  }

  async store({ request, response, session, auth }: HttpContext) {
    const { email, password } = await request.validateUsing(loginValidator)
    // verifyCredentials hashes even for unknown emails, so timing does not reveal accounts.
    const user = await User.verifyCredentials(email, password)
    if (!user.canSignIn) throw new errors.E_INVALID_CREDENTIALS('Invalid user credentials')

    if (user.mfaEnabled) {
      // Password is correct; hold the sign-in until the second factor is checked.
      session.regenerate()
      session.put(PENDING_KEY, { id: user.id, at: Date.now() })
      return response.redirect().toRoute('mfa.challenge')
    }
    await this.#complete(user, { session, auth } as HttpContext)
    return response.redirect().toRoute('overview')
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
      session.flashInputErrors({
        code: 'That code is not valid. Try again or use a recovery code.',
      })
      return response.redirect().back()
    }
    session.forget(PENDING_KEY)
    await this.#complete(user, ctx)
    return response.redirect().toRoute('overview')
  }

  async destroy({ auth, response, session }: HttpContext) {
    await auth.use('web').logout()
    session.clear()
    return response.redirect().toRoute('session.create')
  }

  #pending(session: HttpContext['session']): { id: number; at: number } | null {
    const p = session.get(PENDING_KEY)
    if (!p || typeof p.id !== 'number' || Date.now() - p.at > PENDING_TTL_MS) return null
    return p
  }

  async #complete(user: User, { session, auth }: HttpContext) {
    // Rotate the session id on login to prevent session fixation.
    session.regenerate()
    await auth.use('web').login(user)
    user.lastLoginAt = DateTime.now()
    await user.save()
  }
}
