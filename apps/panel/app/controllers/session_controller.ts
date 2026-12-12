import User from '#models/user'
import { loginValidator } from '#validators/user'
import type { HttpContext } from '@adonisjs/core/http'

export default class SessionController {
  async create({ inertia, response }: HttpContext) {
    if (!(await User.query().first())) return response.redirect().toRoute('setup.create')
    return inertia.render('auth/login', {})
  }

  async store({ request, auth, response, session }: HttpContext) {
    const { email, password } = await request.validateUsing(loginValidator)
    // verifyCredentials hashes even for unknown emails, so timing does not reveal accounts.
    const user = await User.verifyCredentials(email, password)

    // Rotate the session id on login to prevent session fixation.
    session.regenerate()
    await auth.use('web').login(user)
    return response.redirect().toRoute('overview')
  }

  async destroy({ auth, response }: HttpContext) {
    await auth.use('web').logout()
    return response.redirect().toRoute('session.create')
  }
}
