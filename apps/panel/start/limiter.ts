/*
|--------------------------------------------------------------------------
| HTTP rate limiters
|--------------------------------------------------------------------------
*/
import limiter from '@adonisjs/limiter/services/main'
import { PENDING_KEY } from '#services/sign_in'

/**
 * Brute-force protection for sign-in and first-run setup:
 * 5 attempts per minute per IP + email, then blocked for 15 minutes.
 */
export const authThrottle = limiter.define('auth', (ctx) => {
  const email = String(ctx.request.input('email', '')).toLowerCase().slice(0, 254)
  return limiter
    .allowRequests(5)
    .every('1 minute')
    .blockFor('15 mins')
    .usingKey(`auth:${ctx.request.ip()}:${email}`)
})

/**
 * Second-factor codes per account, on top of authThrottle: someone who has the
 * password must not get more guesses by coming from many addresses.
 */
export const mfaThrottle = limiter.define('mfa', (ctx) => {
  return limiter
    .allowRequests(10)
    .every('15 mins')
    .usingKey(`mfa:${ctx.session.get(PENDING_KEY)?.id ?? `ip:${ctx.request.ip()}`}`)
})

/**
 * Single sign-on round trips (start + callback) per IP. No password is
 * checked here, so the ceiling is looser than authThrottle.
 */
export const ssoThrottle = limiter.define('sso', (ctx) => {
  return limiter
    .allowRequests(30)
    .every('1 minute')
    .blockFor('15 mins')
    .usingKey(`sso:${ctx.request.ip()}`)
})

/** General ceiling for authenticated app traffic. */
export const appThrottle = limiter.define('app', (ctx) => {
  return limiter
    .allowRequests(300)
    .every('1 minute')
    .usingKey(`app:${ctx.auth.user?.id ?? ctx.request.ip()}`)
})

/** API ceiling per token owner (people and AI agents). */
export const apiThrottle = limiter.define('api', (ctx) => {
  return limiter
    .allowRequests(600)
    .every('1 minute')
    .usingKey(`api:${ctx.auth.user?.id ?? ctx.request.ip()}`)
})

/** OAuth token requests (ADR 0052): hosted apps share a few addresses, so no long block. */
export const oauthThrottle = limiter.define('oauth', (ctx) => {
  return limiter.allowRequests(120).every('1 minute').usingKey(`oauth:${ctx.request.ip()}`)
})

/** Server agents: generous enough for heartbeats and job polling, per server or IP. */
export const agentThrottle = limiter.define('agent', (ctx) => {
  return limiter
    .allowRequests(240)
    .every('1 minute')
    .usingKey(`agent:${ctx.server?.id ?? ctx.request.ip()}`)
})

/** Enrollment codes: 10 attempts per minute per IP, then blocked for 15 minutes. */
export const enrollThrottle = limiter.define('enroll', (ctx) => {
  return limiter
    .allowRequests(10)
    .every('1 minute')
    .blockFor('15 mins')
    .usingKey(`enroll:${ctx.request.ip()}`)
})

/** Git webhooks: 60 per minute per project and IP. */
export const hookThrottle = limiter.define('hooks', (ctx) => {
  return limiter
    .allowRequests(60)
    .every('1 minute')
    .usingKey(`hooks:${ctx.params.id}:${ctx.request.ip()}`)
})
