import type { HttpContext } from '@adonisjs/core/http'
import type { NextFn } from '@adonisjs/core/types/http'
import { hasRole, type Role } from '#app/access'

/** Requires the signed-in user to hold at least `min` role. Use after `auth`. */
export default class RoleMiddleware {
  async handle(ctx: HttpContext, next: NextFn, options: { min: Role }) {
    const user = ctx.auth.user
    if (!user || !hasRole(user.role, options.min)) {
      return ctx.response.forbidden({ error: 'You do not have permission to do that.' })
    }
    return next()
  }
}
