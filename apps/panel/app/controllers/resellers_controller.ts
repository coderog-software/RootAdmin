import Reseller from '#models/reseller'
import Package from '#models/package'
import { RESELLER_ROLE } from '#app/access'
import { listCustomers } from '#app/operations/customers'
import { listResellers } from '#app/operations/resellers'
import Server from '#models/server'
import { brandView, claimsOf, poolView } from '#services/reseller_pages'
import { resellerServerIds } from '#services/domain_claims'
import { inviteTenant, peopleOf } from '#services/tenant_invites'
import type { HttpContext } from '@adonisjs/core/http'

/** Resellers (M17 part 3): the provider's admins only. */
export default class ResellersController {
  async index(ctx: HttpContext) {
    const pools = await Package.query().whereNull('reseller_id').orderBy('name')
    return ctx.inertia.render('resellers/index', {
      ...(await listResellers()),
      pools: pools.map((p) => ({ id: p.id, name: p.name })),
    })
  }

  async show(ctx: HttpContext) {
    const reseller = await Reseller.findOrFail(ctx.params.id)
    const pools = await Package.query().whereNull('reseller_id').orderBy('name')
    const { resellers } = await listResellers()
    const { customers, packages } = await listCustomers({ resellerId: reseller.id })
    const servers = await Server.query().orderBy('name')
    return ctx.inertia.render('resellers/show', {
      reseller: { ...resellers.find((r) => r.id === reseller.id)!, notes: reseller.notes },
      pools: pools.map((p) => ({ id: p.id, name: p.name })),
      pool: await poolView(reseller),
      customers,
      packages,
      brandForm: brandView(reseller),
      claims: await claimsOf(reseller.id),
      servers: servers.map((x) => ({ id: x.id, name: x.name })),
      assigned: await resellerServerIds(reseller.id),
      ...(await peopleOf({ resellerId: reseller.id })),
    })
  }

  /** Invite a person of this reseller (M17 part 3). */
  async invite(ctx: HttpContext) {
    const reseller = await Reseller.findOrFail(ctx.params.id)
    return inviteTenant(ctx, RESELLER_ROLE, { resellerId: reseller.id })
  }
}
