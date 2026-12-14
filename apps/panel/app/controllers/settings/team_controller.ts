import { DateTime } from 'luxon'
import User from '#models/user'
import Invite from '#models/invite'
import { assignableRoles, roleInfo, type Role } from '#app/access'
import { inviteValidator, roleChangeValidator } from '#validators/user'
import type { HttpContext } from '@adonisjs/core/http'
import { audit } from '#services/audit_log'
import env from '#start/env'
import { urlFor } from '@adonisjs/core/services/url_builder'

export default class TeamController {
  async index(ctx: HttpContext) {
    const { inertia, auth } = ctx
    const me = auth.getUserOrFail()
    // Customers' people (M17) are managed on their customer's page, not here.
    const people = await User.query()
      .where('kind', 'human')
      .whereNull('customer_id')
      .whereNull('reseller_id')
      .orderBy('id')
    const invites = await Invite.query()
      .whereNull('customer_id')
      .whereNull('reseller_id')
      .whereNull('accepted_at')
      .where('expires_at', '>', DateTime.now().toSQL()!)
      .orderBy('id', 'desc')
    return inertia.render('settings/team', {
      people: people.map((u) => ({
        id: u.id,
        fullName: u.fullName,
        email: u.email,
        initials: u.initials,
        role: u.role,
        mfaEnabled: u.mfaEnabled,
        disabled: u.disabledAt !== null,
        lastLoginAt: u.lastLoginAt?.toISO() ?? null,
      })),
      invites: invites.map((i) => ({
        id: i.id,
        email: i.email,
        role: i.role,
        expiresAt: i.expiresAt.toISO()!,
      })),
      assignable: assignableRoles(me.role),
      roleInfo,
      canManage: me.can('admin'),
    })
  }

  async invite(ctx: HttpContext) {
    const { auth, request, response, session } = ctx
    const me = auth.getUserOrFail()
    const { email, role } = await request.validateUsing(inviteValidator)
    if (!assignableRoles(me.role).includes(role)) return response.forbidden()
    if (await User.findBy('email', email)) {
      session.flashInputErrors({ email: 'Someone with this email is already on the team' })
      return response.redirect().back()
    }
    const { token } = await Invite.issue(email, role, me.id)
    // Built from APP_URL, never the Host header, so links cannot be poisoned.
    const link = new URL(urlFor('invite.show', { token }), env.get('APP_URL')).toString()
    await audit(ctx, 'team.invited', { meta: { email, role } })
    session.flash('inviteLink', link)
    session.flash('success', `Invite created for ${email}`)
    return response.redirect().back()
  }

  async revokeInvite(ctx: HttpContext) {
    const { params, response, session } = ctx
    await Invite.query().where('id', params.id).whereNull('accepted_at').delete()
    await audit(ctx, 'team.invite_revoked', { target: `invite:${params.id}` })
    session.flash('success', 'Invite revoked')
    return response.redirect().back()
  }

  async updateRole(ctx: HttpContext) {
    const { auth, params, request, response, session } = ctx
    const me = auth.getUserOrFail()
    const target = await User.query()
      .where('id', params.id)
      .where('kind', 'human')
      .whereNull('customer_id')
      .whereNull('reseller_id')
      .firstOrFail()
    const { role } = await request.validateUsing(roleChangeValidator)
    if (!this.#canManage(me, target) || !assignableRoles(me.role).includes(role as Role)) {
      return response.forbidden()
    }
    if (target.role === 'owner' && role !== 'owner' && (await this.#owners()) <= 1) {
      session.flash('error', 'There must always be at least one owner')
      return response.redirect().back()
    }
    const from = target.role
    target.role = role
    await target.save()
    await audit(ctx, 'team.role_changed', { target: `user:${target.id}`, meta: { from, to: role } })
    session.flash('success', 'Role updated')
    return response.redirect().back()
  }

  async toggleDisabled(ctx: HttpContext) {
    const { auth, params, response, session } = ctx
    const me = auth.getUserOrFail()
    const target = await User.query().where('id', params.id).where('kind', 'human').firstOrFail()
    if (!this.#canManage(me, target)) return response.forbidden()
    if (target.disabledAt === null && target.role === 'owner' && (await this.#owners()) <= 1) {
      session.flash('error', 'You cannot disable the last owner')
      return response.redirect().back()
    }
    target.disabledAt = target.disabledAt ? null : DateTime.now()
    await target.save()
    // A disabled person also loses their API tokens.
    if (target.disabledAt) {
      for (const t of await User.accessTokens.all(target))
        await User.accessTokens.delete(target, t.identifier)
    }
    await audit(ctx, target.disabledAt ? 'team.disabled' : 'team.enabled', {
      target: `user:${target.id}`,
    })
    session.flash('success', target.disabledAt ? 'Access removed' : 'Access restored')
    return response.redirect().back()
  }

  /** Nobody manages themselves here, and only owners manage owners. */
  #canManage(me: User, target: User) {
    if (me.id === target.id) return false
    if (target.role === 'owner') return me.role === 'owner'
    return me.can('admin')
  }

  async #owners() {
    const rows = await User.query()
      .where('role', 'owner')
      .whereNull('disabled_at')
      .count('* as total')
    return Number(rows[0].$extras.total)
  }
}
