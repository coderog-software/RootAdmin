import User from '#models/user'
import { setupValidator } from '#validators/user'
import type { HttpContext } from '@adonisjs/core/http'
import db from '@adonisjs/lucid/services/db'
import { audit } from '#services/audit_log'
import { actorFromUser } from '#services/actor'

/**
 * First-run setup. Creates the owner account only while no user exists,
 * so there is no public sign-up surface once RootAdmin is installed.
 */
export default class SetupController {
  async create({ inertia, response }: HttpContext) {
    if (await User.query().first()) return response.redirect().toRoute('session.create')
    return inertia.render('auth/setup', {})
  }

  async store(ctx: HttpContext) {
    const { request, response, auth } = ctx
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
    await audit(ctx, 'setup.owner_created', {
      actor: actorFromUser(user, 'ui', request.ip()),
      target: `user:${user.id}`,
    })
    return response.redirect().toRoute('overview')
  }
}
