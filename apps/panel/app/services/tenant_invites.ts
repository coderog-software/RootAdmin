import type { HttpContext } from '@adonisjs/core/http'
import vine from '@vinejs/vine'
import { DateTime } from 'luxon'
import { urlFor } from '@adonisjs/core/services/url_builder'
import env from '#start/env'
import Invite from '#models/invite'
import User from '#models/user'
import { audit } from '#services/audit_log'

/**
 * Invites for customers' and resellers' people (M17). Staff invite them from
 * the customer or reseller page; resellers invite their own people and their
 * customers' people. The link is built from APP_URL, never the Host header.
 */
const inviteValidator = vine.create({
  email: vine.string().trim().toLowerCase().email().maxLength(254),
})

type Owner = { customerId: string } | { resellerId: string }

export async function inviteTenant(ctx: HttpContext, role: string, owner: Owner) {
  const { auth, request, response, session } = ctx
  const { email } = await request.validateUsing(inviteValidator)
  if (await User.query().whereRaw('lower(email) = ?', [email]).first()) {
    session.flashInputErrors({ email: 'Someone with this email already has an account' })
    return response.redirect().back()
  }
  const { token } = await Invite.issue(email, role, auth.getUserOrFail().id, owner)
  const link = new URL(urlFor('invite.show', { token }), env.get('APP_URL')).toString()
  const target =
    'customerId' in owner ? `customer:${owner.customerId}` : `reseller:${owner.resellerId}`
  await audit(ctx, 'customerId' in owner ? 'customer.invited' : 'reseller.invited', {
    target,
    meta: { email },
  })
  session.flash('inviteLink', link)
  session.flash('success', `Invite created for ${email}`)
  return response.redirect().back()
}

/** People and open invites of one customer or reseller, for its page. */
export async function peopleOf(owner: Owner) {
  const column = 'customerId' in owner ? 'customer_id' : 'reseller_id'
  const id = 'customerId' in owner ? owner.customerId : owner.resellerId
  const [people, invites] = await Promise.all([
    User.query().where(column, id).orderBy('id'),
    Invite.query()
      .where(column, id)
      .whereNull('accepted_at')
      .where('expires_at', '>', DateTime.now().toSQL()!)
      .orderBy('id', 'desc'),
  ])
  return {
    people: people.map((u) => ({
      id: u.id,
      email: u.email,
      fullName: u.fullName,
      disabled: u.disabledAt !== null,
      lastLoginAt: u.lastLoginAt?.toISO() ?? null,
    })),
    invites: invites.map((i) => ({ id: i.id, email: i.email, expiresAt: i.expiresAt.toISO() })),
  }
}
