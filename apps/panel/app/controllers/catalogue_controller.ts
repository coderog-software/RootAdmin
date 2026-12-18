import type { HttpContext } from '@adonisjs/core/http'
import Server from '#models/server'
import Customer from '#models/customer'
import { hasRole } from '#app/access'
import { TEMPLATES, describeTemplate } from '#app/catalogue/templates'
import { operations } from '#app/operations/index'
import { denyRequest } from '#app/operations/policy'
import { actorFrom } from '#services/actor'

/** The template catalogue (M18): deploying runs the template.deploy operation. */
export default class CatalogueController {
  async index(ctx: HttpContext) {
    const actor = actorFrom(ctx)
    const deploy = operations.get('template.deploy')
    const admin = hasRole(actor.role, 'admin')
    const servers = await Server.query().orderBy('name')
    const customers = admin ? await Customer.query().orderBy('name') : []
    return ctx.inertia.render('catalogue/index', {
      templates: TEMPLATES.map(describeTemplate),
      servers: servers
        .filter((s) => s.status === 'online' || s.status === 'offline')
        .map((s) => ({ id: s.id, name: s.name })),
      customers: customers
        .filter((c) => c.status === 'active')
        .map((c) => ({ id: c.id, name: c.name })),
      canDeploy: !!deploy && denyRequest(deploy, actor) === null,
      isAdmin: admin,
    })
  }
}
