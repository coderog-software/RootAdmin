import type { HttpContext } from '@adonisjs/core/http'
import type { NextFn } from '@adonisjs/core/types/http'
import type { Scope } from '#app/access'

/**
 * For API routes: the bearer token must carry `scope`. Use after
 * `auth({ guards: ['api'] })`.
 */
export default class ScopeMiddleware {
  async handle(ctx: HttpContext, next: NextFn, options: { scope: Scope }) {
    const token = ctx.auth.use('api').user?.currentAccessToken
    if (!token || !token.allows(options.scope)) {
      return ctx.response.forbidden({ error: `Token is missing the "${options.scope}" scope.` })
    }
    return next()
  }
}
