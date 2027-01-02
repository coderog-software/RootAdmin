import type { HttpContext } from '@adonisjs/core/http'
import User from '#models/user'
import { publicSsoConfig, redirectUri, ssoConfig } from '#services/oidc'

/** Settings › Single sign-on (admins). Changes go through the sso.oidc.set operation. */
export default class SsoController {
  async show(ctx: HttpContext) {
    const linked = await User.query().whereNotNull('sso_subject').count('* as n').first()
    return ctx.inertia.render('settings/sso', {
      config: publicSsoConfig(await ssoConfig()),
      redirectUri: redirectUri(),
      linkedUsers: Number(linked?.$extras.n ?? 0),
      isOwner: ctx.auth.getUserOrFail().role === 'owner',
    })
  }
}
