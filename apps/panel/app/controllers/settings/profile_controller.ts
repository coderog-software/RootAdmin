import hash from '@adonisjs/core/services/hash'
import { passwordChangeValidator, profileValidator } from '#validators/user'
import type { HttpContext } from '@adonisjs/core/http'

export default class ProfileController {
  async show({ inertia }: HttpContext) {
    return inertia.render('settings/profile', {})
  }

  async update({ auth, request, response, session }: HttpContext) {
    const user = auth.getUserOrFail()
    const { fullName } = await request.validateUsing(profileValidator)
    user.fullName = fullName
    await user.save()
    session.flash('success', 'Profile saved')
    return response.redirect().back()
  }

  async password({ auth, request, response, session }: HttpContext) {
    const user = auth.getUserOrFail()
    const { currentPassword, password } = await request.validateUsing(passwordChangeValidator)
    if (!(await hash.verify(user.password, currentPassword))) {
      session.flashInputErrors({ currentPassword: 'Current password is incorrect' })
      return response.redirect().back()
    }
    user.password = password
    await user.save()
    session.regenerate()
    session.flash('success', 'Password changed')
    return response.redirect().back()
  }
}
