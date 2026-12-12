import db from '@adonisjs/lucid/services/db'
import { DateTime } from 'luxon'
import User from '#models/user'
import Invite from '#models/invite'
import { acceptInviteValidator } from '#validators/user'
import type { HttpContext } from '@adonisjs/core/http'

/** Accepting a team invite: the only way new people join after setup. */
export default class InvitesController {
  async show({ params, inertia, response, session }: HttpContext) {
    const invite = await Invite.findUsable(params.token)
    if (!invite) {
      session.flash('error', 'This invite link is invalid or has expired')
      return response.redirect().toRoute('session.create')
    }
    return inertia.render('auth/invite', {
      email: invite.email,
      role: invite.role,
      token: params.token,
    })
  }

  async accept({ params, request, response, auth, session }: HttpContext) {
    const { fullName, password } = await request.validateUsing(acceptInviteValidator)
    const user = await db.transaction(async (trx) => {
      // Every query here must use `trx`: SQLite has one connection, so a
      // query outside the transaction would wait on it forever.
      const invite = await Invite.findUsable(params.token, trx)
      if (!invite) return null
      invite.acceptedAt = DateTime.now()
      await invite.save()
      if (await User.query({ client: trx }).where('email', invite.email).first()) return null
      return User.create(
        { fullName, email: invite.email, password, role: invite.role },
        { client: trx }
      )
    })
    if (!user) {
      session.flash('error', 'This invite link is invalid or has expired')
      return response.redirect().toRoute('session.create')
    }
    session.regenerate()
    await auth.use('web').login(user)
    return response.redirect().toRoute('overview')
  }
}
