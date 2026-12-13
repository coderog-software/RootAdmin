import Addon from '#models/addon'
import Customer from '#models/customer'
import Project from '#models/project'
import { listCustomers } from '#app/operations/customers'
import { LIMITS } from '#services/customer_limits'
import type { HttpContext } from '@adonisjs/core/http'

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
    })
  }
}
