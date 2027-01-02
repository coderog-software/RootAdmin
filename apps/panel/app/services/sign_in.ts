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
