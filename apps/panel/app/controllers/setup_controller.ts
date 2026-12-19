import User from '#models/user'
import { setupValidator } from '#validators/user'
import type { HttpContext } from '@adonisjs/core/http'
import db from '@adonisjs/lucid/services/db'
import { audit } from '#services/audit_log'
import { actorFromUser } from '#services/actor'
import { createHash, timingSafeEqual } from 'node:crypto'
import env from '#start/env'

/**
 * With SETUP_TOKEN set (the installer sets it), only someone holding the
 * setup link can create the owner, so a freshly installed panel on a public
 * address cannot be claimed by whoever finds it first.
 */
function tokenOk(given: unknown): boolean {
  const expected = env.get('SETUP_TOKEN')
  if (!expected) return true
  if (typeof given !== 'string' || !given) return false
  const hash = (v: string) => createHash('sha256').update(v).digest()
  return timingSafeEqual(hash(given), hash(expected))
}

/**
 * First-run setup. Creates the owner account only while no user exists,
 * so there is no public sign-up surface once RootAdmin is installed.
 */
export default class SetupController {
  async create({ inertia, request, response }: HttpContext) {
    if (await User.query().first()) return response.redirect().toRoute('session.create')
    const token = request.qs().token
    if (!tokenOk(token)) return inertia.render('auth/setup', { locked: true, setupToken: '' })
    return inertia.render('auth/setup', {
      locked: false,
      setupToken: typeof token === 'string' ? token : '',
    })
  }

  async store(ctx: HttpContext) {
    const { request, response, auth } = ctx
    if (!tokenOk(request.input('setupToken'))) {
      return response.forbidden({ error: 'Open the setup link that the installer printed.' })
    }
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
