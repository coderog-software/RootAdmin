import User from '#models/user'
import { setupValidator } from '#validators/user'
import type { HttpContext } from '@adonisjs/core/http'
import db from '@adonisjs/lucid/services/db'

/**
 * First-run setup. Creates the owner account only while no user exists,
 * so there is no public sign-up surface once RootAdmin is installed.
 */
export default class SetupController {
  async create({ inertia, response }: HttpContext) {
    if (await User.query().first()) return response.redirect().toRoute('session.create')
    return inertia.render('auth/setup', {})
  }

  async store({ request, response, auth }: HttpContext) {
    const { fullName, email, password } = await request.validateUsing(setupValidator)

    // Check-and-create in one transaction so two concurrent requests
    // cannot both become the owner.
    const user = await db.transaction(async (trx) => {
      const existing = await User.query({ client: trx }).first()
      if (existing) return null
      return User.create({ fullName, email, password, role: 'owner' }, { client: trx })
    })
    if (!user) return response.redirect().toRoute('session.create')

    await auth.use('web').login(user)
    return response.redirect().toRoute('overview')
  }
}
