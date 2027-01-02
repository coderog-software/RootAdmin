import Plugin from '#models/plugin'
import { operationName } from '#services/plugins'
import type { HttpContext } from '@adonisjs/core/http'

/** Plugins (M18): installed plugins, pending changes and their operations. Admins only. */
export default class PluginsController {
  async index(ctx: HttpContext) {
    const plugins = await Plugin.query().orderBy('name')
    return ctx.inertia.render('plugins/index', {
      plugins: plugins.map((p) => {
        const m = p.approved
        const pending = p.pending
        return {
          id: p.id,
          slug: p.slug,
          name: p.name,
          version: p.version,
          description: m.description,
          url: p.url,
          privateOk: p.privateOk,
          enabled: p.enabled,
          scopes: m.scopes,
          events: m.events,
          operations: m.operations.map((o) => ({
            name: operationName(p.slug, o.name),
            title: o.title,
            risk: o.risk,
            minRole: o.minRole,
          })),
          pending: pending
            ? {
                version: pending.version,
                operations: pending.operations.map((o) => o.name),
                newScopes: pending.scopes.filter((s) => !m.scopes.includes(s)),
              }
            : null,
          lastError: p.lastError,
          lastCalledAt: p.lastCalledAt?.toISO() ?? null,
        }
      }),
    })
  }
}
