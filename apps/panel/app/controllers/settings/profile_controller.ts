import hash from '@adonisjs/core/services/hash'
import { passwordChangeValidator, profileValidator } from '#validators/user'
import type { HttpContext } from '@adonisjs/core/http'
import { audit } from '#services/audit_log'

export default class ProfileController {
  async show(ctx: HttpContext) {
    const { inertia } = ctx
    return inertia.render('settings/profile', {})
  }

  async update(ctx: HttpContext) {
    const { auth, request, response, session } = ctx
    const user = auth.getUserOrFail()
    const { fullName } = await request.validateUsing(profileValidator)
    user.fullName = fullName
    await user.save()
    session.flash('success', 'Profile saved')
    return response.redirect().back()
  }

  async password(ctx: HttpContext) {
    const { auth, request, response, session } = ctx
    const user = auth.getUserOrFail()
    const { currentPassword, password } = await request.validateUsing(passwordChangeValidator)
    if (!(await hash.verify(user.password, currentPassword))) {
      await audit(ctx, 'account.password_changed', { outcome: 'failure' })
      session.flashInputErrors({ currentPassword: 'Current password is incorrect' })
      return response.redirect().back()
    }
    user.password = password
    await user.save()
    session.regenerate()
    await audit(ctx, 'account.password_changed')
    session.flash('success', 'Password changed')
    return response.redirect().back()
  }
}
