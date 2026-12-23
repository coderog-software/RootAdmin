import db from '@adonisjs/lucid/services/db'
import { DateTime } from 'luxon'
import User from '#models/user'
import Invite from '#models/invite'
import { acceptInviteValidator } from '#validators/user'
import type { HttpContext } from '@adonisjs/core/http'
import { audit } from '#services/audit_log'
import { actorFromUser } from '#services/actor'

/** Accepting a team invite: the only way new people join after setup. */
export default class InvitesController {
  async show(ctx: HttpContext) {
    const { params, inertia, response, session } = ctx
    const invite = await Invite.findUsable(params.token)
    if (!invite) {
      session.flash('error', 'This invite link is invalid or has expired')
      return response.redirect().toRoute('session.create')
    }
    // A reseller's invite shows the reseller's brand, not the provider's.
    ctx.brandOwner = { customerId: invite.customerId, resellerId: invite.resellerId }
    return inertia.render('auth/invite', {
      email: invite.email,
      role: invite.customerId ? 'customer' : invite.role,
      token: params.token,
    })
  }

  async accept(ctx: HttpContext) {
    const { params, request, response, auth, session } = ctx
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
        {
          fullName,
          email: invite.email,
          password,
          role: invite.role,
          // A customer's person (M17): the portal only.
          customerId: invite.customerId,
          // A reseller's person (M17 part 3): the reseller's area only.
          resellerId: invite.resellerId,
        },
        { client: trx }
      )
    })
    if (!user) {
      session.flash('error', 'This invite link is invalid or has expired')
      return response.redirect().toRoute('session.create')
    }
    session.regenerate()
    await auth.use('web').login(user)
    await audit(ctx, 'team.invite_accepted', {
      actor: actorFromUser(user, 'ui', request.ip()),
      target: `user:${user.id}`,
      meta: { role: user.role },
    })
    return response.redirect().toRoute(user.homeRoute)
  }
}
