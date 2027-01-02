import { randomBytes } from 'node:crypto'
import type { HttpContext } from '@adonisjs/core/http'
import User from '#models/user'
import { audit } from '#services/audit_log'
import { actorFromUser } from '#services/actor'
import { completeSignIn, holdForMfa } from '#services/sign_in'
import {
  type Pending,
  domainAllowed,
  finishSignIn,
  identityOf,
  mappedRole,
  ssoConfig,
  startSignIn,
} from '#services/oidc'

const PENDING = 'sso_pending'
const TTL_MS = 10 * 60 * 1000

/** Sign-in with the OpenID Connect provider an admin set up (M15 part 5). */
export default class SsoController {
  /** GET /login/sso: off to the provider. */
  async start(ctx: HttpContext) {
    const { response, session } = ctx
    const c = await ssoConfig()
    if (!c.enabled) return response.redirect().withQs(false).toRoute('session.create')
    try {
      const { url, pending } = await startSignIn(c)
      session.put(PENDING, pending)
      return response.redirect(url)
    } catch (error) {
      return this.#fail(ctx, (error as Error).message)
    }
  }

  /** GET /login/sso/finish: back from the provider with a code, by way of landing_middleware. */
  async finish(ctx: HttpContext) {
    const { request, response, session } = ctx
    const c = await ssoConfig()
    if (!c.enabled) return response.redirect().withQs(false).toRoute('session.create')
    const pending = session.pull(PENDING) as Pending | undefined
    const qs = request.qs()
    if (!pending || Date.now() - pending.at > TTL_MS || qs.state !== pending.state) {
      return this.#fail(ctx, 'That sign-in link expired or was not started here. Try again.')
    }
    if (typeof qs.error === 'string') {
      return this.#fail(ctx, `The provider stopped the sign-in (${qs.error.slice(0, 60)}).`)
    }
    if (typeof qs.code !== 'string' || !qs.code || qs.code.length > 2048) {
      return this.#fail(ctx, 'The provider sent no sign-in code.')
    }

    let who
    try {
      who = identityOf(c, await finishSignIn(c, qs.code, pending))
    } catch (error) {
      return this.#fail(ctx, (error as Error).message)
    }

    // Known by this provider already, else matched once by verified email.
    let user = await User.findBy('sso_subject', who.subject)
    if (!user && who.email && who.emailVerified) {
      user = await User.query().whereRaw('lower(email) = ?', [who.email]).first()
      if (user?.ssoSubject) user = null // linked to another identity: never take it over
    }
    if (!domainAllowed(c, who.email)) {
      return this.#fail(ctx, 'Your email domain is not allowed to sign in here.', who.email)
    }
    const role = mappedRole(c, who.groups)
    if (!user) {
      if (!c.autoCreate || !who.email || !who.emailVerified) {
        return this.#fail(
          ctx,
          'There is no RootAdmin account for you yet. Ask an admin to invite you.',
          who.email
        )
      }
      if (await User.query().whereRaw('lower(email) = ?', [who.email]).first()) {
        return this.#fail(ctx, 'An account with your email is linked to someone else.', who.email)
      }
      user = await User.create({
        email: who.email,
        fullName: who.name,
        // Never used: these accounts sign in through the provider.
        password: randomBytes(32).toString('base64url'),
        role: role ?? c.defaultRole,
        kind: 'human',
        ssoSubject: who.subject,
      })
      await audit(ctx, 'team.sso_user_created', {
        actor: actorFromUser(user, 'ui', request.ip()),
        target: `user:${user.id}`,
        meta: { via: 'sso', role: user.role },
      })
    }
    if (!user.canSignIn) return this.#fail(ctx, 'This account is turned off.', who.email)
    // Single sign-on is the provider's staff directory: never a customer's or reseller's account (M17),
    // whose role group mapping would otherwise change.
    if (user.isTenant) {
      return this.#fail(ctx, 'Customer accounts sign in with their password.', who.email)
    }

    if (!user.ssoSubject) user.ssoSubject = who.subject
    // Group mapping keeps roles in step with the provider. Owners are never changed.
    if (role && user.role !== 'owner' && user.role !== role) {
      await audit(ctx, 'team.role_changed', {
        actor: actorFromUser(user, 'ui', request.ip()),
        target: `user:${user.id}`,
        meta: { from: user.role, to: role, via: 'sso groups' },
      })
      user.role = role
    }
    await user.save()

    if (user.mfaEnabled) {
      holdForMfa(session, user, 'sso')
      return response.redirect().withQs(false).toRoute('mfa.challenge')
    }
    await completeSignIn(user, ctx, 'sso')
    return response.redirect().withQs(false).toRoute('overview')
  }

  async #fail(ctx: HttpContext, message: string, email?: string | null) {
    await audit(ctx, 'auth.login', {
      outcome: 'failure',
      meta: { method: 'sso', reason: message.slice(0, 200), ...(email ? { email } : {}) },
    })
    ctx.session.flashInputErrors({ sso: message })
    return ctx.response.redirect().withQs(false).toRoute('session.create')
  }
}
