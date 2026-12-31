import type { HttpContext } from '@adonisjs/core/http'
import type { NextFn } from '@adonisjs/core/types/http'
import type { Authenticators } from '@adonisjs/auth/types'
import { errors } from '@adonisjs/auth'
import { rememberConsent } from '#services/sign_in'

/**
 * Requires an authenticated, active principal. Session users must be people
 * (agents use API tokens only); disabled accounts are rejected everywhere.
 */
export default class AuthMiddleware {
  redirectTo = '/login'

  async handle(
    ctx: HttpContext,
    next: NextFn,
    options: { guards?: (keyof Authenticators)[] } = {}
  ) {
    if (ctx.route?.name === 'oauth.consent' && !(await ctx.auth.use('web').check())) {
      rememberConsent(ctx)
    }
    await ctx.auth.authenticateUsing(options.guards, { loginRoute: this.redirectTo })
    const user = ctx.auth.user!
    const viaSession = ctx.auth.authenticatedViaGuard === 'web'

    // Customers' and resellers' people (M17) use the web UI only: no API tokens.
    const customerToken = !viaSession && user.isTenant
    if (user.disabledAt !== null || (viaSession && user.kind !== 'human') || customerToken) {
      if (viaSession) await ctx.auth.use('web').logout()
      throw new errors.E_UNAUTHORIZED_ACCESS('Account is disabled', {
        guardDriverName: viaSession ? 'session' : 'access_tokens',
        redirectTo: this.redirectTo,
      })
    }
    return next()
  }
}
