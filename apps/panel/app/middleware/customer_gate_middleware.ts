import type { HttpContext } from '@adonisjs/core/http'
import type { NextFn } from '@adonisjs/core/types/http'

/**
 * Hosting customers' people (M17) see the portal and their own account,
 * nothing else: every other route sends them to the portal (or is refused).
 * Default deny, so a page added later is closed to customers until it is
 * added here on purpose. Staff are sent away from the portal.
 */
export const CUSTOMER_ROUTES = new Set([
  'portal.index',
  'portal.projects.show',
  'portal.builds.log',
  'portal.logs',
  'portal.operations.show',
  'operations.store',
  'settings.profile',
  'settings.profile.update',
  'settings.password',
  'settings.security',
  'settings.mfa.start',
  'settings.mfa.confirm',
  'settings.mfa.recovery',
  'settings.mfa.disable',
  'session.destroy',
])

export default class CustomerGateMiddleware {
  async handle(ctx: HttpContext, next: NextFn) {
    const user = ctx.auth.user
    const name = ctx.route?.name ?? ''
    if (!user) return next()
    if (!user.isCustomer) {
      if (name.startsWith('portal.')) return ctx.response.redirect().toRoute('overview')
      return next()
    }
    if (CUSTOMER_ROUTES.has(name)) return next()
    // Page visits (plain or Inertia) go to the portal; other calls are refused.
    const pageVisit = !ctx.request.ajax() || ctx.request.header('x-inertia') === 'true'
    if (ctx.request.method() === 'GET' && pageVisit) {
      return ctx.response.redirect().toRoute('portal.index')
    }
    return ctx.response.forbidden({ error: 'Not available to customer accounts.' })
  }
}
