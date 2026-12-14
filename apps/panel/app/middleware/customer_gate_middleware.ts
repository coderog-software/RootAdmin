import type { HttpContext } from '@adonisjs/core/http'
import type { NextFn } from '@adonisjs/core/types/http'

/**
 * Hosting customers' people (M17) see the portal and their own account, and
 * resellers' people their own area, nothing else: every other route sends
 * them home (or is refused). Default deny, so a page added later is closed
 * to them until it is added here on purpose. Staff are sent away from both.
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

/** What a reseller's people reach (M17 part 3): their own area and their own account. */
export const RESELLER_ROUTES = new Set([
  'reseller.index',
  'reseller.customers.show',
  'reseller.customers.invite',
  'reseller.projects.show',
  'reseller.builds.log',
  'reseller.logs',
  'reseller.account',
  'reseller.invite',
  'reseller.people.toggle',
  'reseller.operations.show',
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
    if (!user.isTenant) {
      // Staff never use the customer portal or a reseller's area.
      if (name.startsWith('portal.') || name.startsWith('reseller.')) {
        return ctx.response.redirect().toRoute('overview')
      }
      return next()
    }
    const allowed = user.isCustomer ? CUSTOMER_ROUTES : RESELLER_ROUTES
    if (allowed.has(name)) return next()
    // Page visits (plain or Inertia) go to their own home; other calls are refused.
    const pageVisit = !ctx.request.ajax() || ctx.request.header('x-inertia') === 'true'
    if (ctx.request.method() === 'GET' && pageVisit) {
      return ctx.response.redirect().toRoute(user.homeRoute)
    }
    return ctx.response.forbidden({ error: 'Not available to this account.' })
  }
}
