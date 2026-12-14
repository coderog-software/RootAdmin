import Addon from '#models/addon'
import Customer from '#models/customer'
import Project from '#models/project'
import { listCustomers } from '#app/operations/customers'
import { LIMITS } from '#services/customer_limits'
import vine from '@vinejs/vine'
import { DateTime } from 'luxon'
import env from '#start/env'
import User from '#models/user'
import Invite from '#models/invite'
import { CUSTOMER_ROLE } from '#app/access'
import { audit } from '#services/audit_log'
import { urlFor } from '@adonisjs/core/services/url_builder'
import type { HttpContext } from '@adonisjs/core/http'

const customerInvite = vine.create({
  email: vine.string().trim().toLowerCase().email().maxLength(254),
})

/** Hosting customers and packages (M17). Admin routes only: it holds contact details. */
export default class CustomersController {
  async index(ctx: HttpContext) {
    return ctx.inertia.render('customers/index', {
      ...(await listCustomers()),
      limits: LIMITS.map((l) => ({ key: l.key, column: l.column, label: l.label })),
    })
  }

  async show(ctx: HttpContext) {
    const customer = await Customer.findOrFail(ctx.params.id)
    const { packages, customers } = await listCustomers()
    const [projects, addons, others] = await Promise.all([
      Project.query().where('customer_id', customer.id).orderBy('name'),
      Addon.query().where('customer_id', customer.id).orderBy('name'),
      Project.query().whereNull('customer_id').select('id', 'name').orderBy('name'),
    ])
    const people = await User.query().where('customer_id', customer.id).orderBy('id')
    const invites = await Invite.query()
      .where('customer_id', customer.id)
      .whereNull('accepted_at')
      .where('expires_at', '>', DateTime.now().toSQL()!)
      .orderBy('id', 'desc')
    return ctx.inertia.render('customers/show', {
      customer: customers.find((c) => c.id === customer.id)!,
      packages,
      limits: LIMITS.map((l) => ({ key: l.key, column: l.column, label: l.label })),
      projects: projects.map((p) => ({
        id: p.id,
        name: p.name,
        replicas: p.replicas,
        memoryMb: p.memoryMb,
        cpus: p.cpus === null ? null : Number(p.cpus),
      })),
      addons: addons.map((a) => ({ id: a.id, name: a.name, kind: a.kind, memoryMb: a.memoryMb })),
      unassigned: others.map((p) => ({ id: p.id, name: p.name })),
      people: people.map((u) => ({
        id: u.id,
        email: u.email,
        fullName: u.fullName,
        disabled: u.disabledAt !== null,
        lastLoginAt: u.lastLoginAt?.toISO() ?? null,
      })),
      invites: invites.map((i) => ({ id: i.id, email: i.email, expiresAt: i.expiresAt.toISO() })),
    })
  }

  /** Invite a person of this customer to the portal (M17 part 2). */
  async invite(ctx: HttpContext) {
    const { auth, params, request, response, session } = ctx
    const customer = await Customer.findOrFail(params.id)
    const { email } = await request.validateUsing(customerInvite)
    if (await User.query().whereRaw('lower(email) = ?', [email]).first()) {
      session.flashInputErrors({ email: 'Someone with this email already has an account' })
      return response.redirect().back()
    }
    const { token } = await Invite.issue(email, CUSTOMER_ROLE, auth.getUserOrFail().id, customer.id)
    // Built from APP_URL, never the Host header, so links cannot be poisoned.
    const link = new URL(urlFor('invite.show', { token }), env.get('APP_URL')).toString()
    await audit(ctx, 'customer.invited', { target: `customer:${customer.id}`, meta: { email } })
    session.flash('inviteLink', link)
    session.flash('success', `Invite created for ${email}`)
    return response.redirect().back()
  }
}
