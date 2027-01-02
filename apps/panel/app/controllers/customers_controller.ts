import Customer from '#models/customer'
import { CUSTOMER_ROLE } from '#app/access'
import { customerPage, customersPage } from '#services/customer_pages'
import { inviteTenant } from '#services/tenant_invites'
import type { HttpContext } from '@adonisjs/core/http'

/** Hosting customers and packages (M17). Admin routes only: it holds contact details. */
export default class CustomersController {
  async index(ctx: HttpContext) {
    return ctx.inertia.render('customers/index', await customersPage('staff', null))
  }

  async show(ctx: HttpContext) {
    const customer = await Customer.findOrFail(ctx.params.id)
    return ctx.inertia.render('customers/show', await customerPage('staff', customer))
  }

  /** Invite a person of this customer to the portal (M17 part 2). */
  async invite(ctx: HttpContext) {
    const customer = await Customer.findOrFail(ctx.params.id)
    return inviteTenant(ctx, CUSTOMER_ROLE, { customerId: customer.id })
  }
}
