import type { HttpContext } from '@adonisjs/core/http'
import vine from '@vinejs/vine'
import { hasRole } from '#app/access'
import { audit } from '#services/audit_log'
import { REF_PATTERN, getAccount, issueLoginLink } from '#services/billing'

const loginLinkValidator = vine.create({
  ref: vine.string().trim().minLength(1).maxLength(120).regex(REF_PATTERN),
})

/**
 * Billing systems (M17 part 4). Not an operation: the link is a credential,
 * and operation results are kept and shown, so it is returned once here.
 */
export default class ApiBillingController {
  /** POST /api/v1/billing/login-links { ref }: admin token with customers:write. */
  async loginLink(ctx: HttpContext) {
    const { request, response, auth } = ctx
    const user = auth.use('api').getUserOrFail()
    if (!hasRole(user.role, 'admin')) {
      return response.forbidden({ error: 'Only an admin token can create sign-in links' })
    }
    const { ref } = await request.validateUsing(loginLinkValidator)
    let link
    try {
      link = await issueLoginLink(await getAccount(ref), user.id)
    } catch (error) {
      return response.unprocessableEntity({ error: (error as Error).message })
    }
    await audit(ctx, 'billing.login_link', { meta: { ref, person: link.email } })
    return response.created({ data: { url: link.url, expiresAt: link.expiresAt } })
  }
}
