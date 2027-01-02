import { DateTime } from 'luxon'
import type { HttpContext } from '@adonisjs/core/http'
import type User from '#models/user'
import { audit } from '#services/audit_log'
import { actorFromUser } from '#services/actor'

/** Shared by password and single sign-on logins. */

export const PENDING_KEY = 'mfa_pending'

/** First factor done; hold the sign-in until the second factor is checked. */
export function holdForMfa(session: HttpContext['session'], user: User, method: string) {
  session.regenerate()
  session.put(PENDING_KEY, { id: user.id, at: Date.now(), method })
}

const NEXT_KEY = 'signin_next'
const NEXT_TTL_MS = 10 * 60 * 1000

/** Come back to the app that asked to connect (ADR 0052) once signed in. */
export function rememberConsent(ctx: HttpContext) {
  ctx.session.put(NEXT_KEY, { qs: ctx.request.parsedUrl.query ?? '', at: Date.now() })
}

/** After signing in: the waiting consent page, or the person's own home. */
export function redirectAfterSignIn(ctx: HttpContext, user: User) {
  const next = ctx.session.pull(NEXT_KEY) as { qs: string; at: number } | undefined
  const redirect = ctx.response.redirect().withQs(false)
  // The path is fixed here, so this can never send anyone to another site.
  if (next && Date.now() - next.at < NEXT_TTL_MS && !user.isTenant) {
    return redirect.toPath(`/oauth/consent?${next.qs}`)
  }
  return redirect.toRoute(user.homeRoute)
}

export async function completeSignIn(user: User, ctx: HttpContext, method: string) {
  const { session, auth } = ctx
  // Rotate the session id on login to prevent session fixation.
  session.regenerate()
  await auth.use('web').login(user)
  user.lastLoginAt = DateTime.now()
  await user.save()
  await audit(ctx, 'auth.login', {
    actor: actorFromUser(user, 'ui', ctx.request.ip()),
    meta: { mfa: user.mfaEnabled, method },
  })
}
