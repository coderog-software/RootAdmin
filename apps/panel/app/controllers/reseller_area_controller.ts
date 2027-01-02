import { DateTime } from 'luxon'
import db from '@adonisjs/lucid/services/db'
import Customer from '#models/customer'
import Operation from '#models/operation'
import Reseller from '#models/reseller'
import User from '#models/user'
import { CUSTOMER_ROLE, RESELLER_ROLE } from '#app/access'
import { audit } from '#services/audit_log'
import { customerPage, customersPage } from '#services/customer_pages'
import { brandView, claimsOf, poolView } from '#services/reseller_pages'
import { inviteTenant, peopleOf } from '#services/tenant_invites'
import type { HttpContext } from '@adonisjs/core/http'

/**
 * A reseller's own area (M17 part 3). Every query is scoped to the signed-in
 * person's reseller: another reseller's ids are a 404, the same as missing
 * ones. Changes go through operations, checked by reseller_access.ts.
 */
export default class ResellerAreaController {
  async #reseller(ctx: HttpContext) {
    return Reseller.findOrFail(ctx.auth.getUserOrFail().resellerId)
  }

  async #customer(ctx: HttpContext, reseller: Reseller) {
    return Customer.query()
      .where('id', ctx.params.id)
      .where('reseller_id', reseller.id)
      .firstOrFail()
  }

  #refuseSuspended(ctx: HttpContext, reseller: Reseller) {
    if (reseller.status !== 'suspended') return null
    ctx.session.flash('error', 'Your reseller account is suspended')
    return ctx.response.redirect().back()
  }

  async index(ctx: HttpContext) {
    const reseller = await this.#reseller(ctx)
    return ctx.inertia.render('customers/index', {
      ...(await customersPage('reseller', reseller.id)),
      reseller: {
        name: reseller.name,
        status: reseller.status,
        suspendReason: reseller.suspendReason,
      },
      pool: await poolView(reseller),
    })
  }

  async customer(ctx: HttpContext) {
    const reseller = await this.#reseller(ctx)
    const customer = await this.#customer(ctx, reseller)
    return ctx.inertia.render('customers/show', await customerPage('reseller', customer))
  }

  async inviteCustomer(ctx: HttpContext) {
    const reseller = await this.#reseller(ctx)
    const customer = await this.#customer(ctx, reseller)
    return (
      this.#refuseSuspended(ctx, reseller) ??
      inviteTenant(ctx, CUSTOMER_ROLE, { customerId: customer.id })
    )
  }

  async account(ctx: HttpContext) {
    const reseller = await this.#reseller(ctx)
    return ctx.inertia.render('reseller/account', {
      reseller: { id: reseller.id, name: reseller.name, status: reseller.status },
      brandForm: brandView(reseller),
      claims: await claimsOf(reseller.id),
      ...(await peopleOf({ resellerId: reseller.id })),
    })
  }

  async invite(ctx: HttpContext) {
    const reseller = await this.#reseller(ctx)
    return (
      this.#refuseSuspended(ctx, reseller) ??
      inviteTenant(ctx, RESELLER_ROLE, { resellerId: reseller.id })
    )
  }

  /** Turn off (or on) one of the reseller's people, or a person of one of its customers. */
  async togglePerson(ctx: HttpContext) {
    const reseller = await this.#reseller(ctx)
    const refused = this.#refuseSuspended(ctx, reseller)
    if (refused) return refused
    const me = ctx.auth.getUserOrFail()
    const target = await User.query()
      .where('id', ctx.params.id)
      .whereNot('id', me.id)
      .where((q) =>
        q
          .where('reseller_id', reseller.id)
          .orWhereIn(
            'customer_id',
            db.from('customers').where('reseller_id', reseller.id).select('id')
          )
      )
      .firstOrFail()
    target.disabledAt = target.disabledAt ? null : DateTime.now()
    await target.save()
    await audit(ctx, target.disabledAt ? 'team.disabled' : 'team.enabled', {
      target: `user:${target.id}`,
    })
    ctx.session.flash('success', target.disabledAt ? 'Access removed' : 'Access restored')
    return ctx.response.redirect().back()
  }

  /** Requests this person made, and only those. */
  async operation(ctx: HttpContext) {
    const op = await Operation.query()
      .where('id', ctx.params.id)
      .where('actor_id', ctx.auth.getUserOrFail().id)
      .firstOrFail()
    const input = JSON.parse(op.input) as Record<string, unknown>
    return ctx.inertia.render('reseller/operation', {
      operation: {
        id: op.id,
        name: op.name,
        status: op.status,
        error: op.error,
        createdAt: op.createdAt.toISO(),
        finishedAt: op.finishedAt?.toISO() ?? null,
        customerId: typeof input.customerId === 'string' ? input.customerId : null,
      },
    })
  }
}
