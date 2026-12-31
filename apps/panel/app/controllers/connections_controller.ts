import Connection from '#models/connection'
import { PROVIDERS, isProvider } from '#services/dns_providers'
import type { HttpContext } from '@adonisjs/core/http'

/** Accounts at other services. Admin routes only. Changes run as connection.* operations. */
export default class ConnectionsController {
  async index(ctx: HttpContext) {
    const rows = await Connection.query().orderBy('name')
    return ctx.inertia.render('connections/index', {
      providers: Object.entries(PROVIDERS).map(([id, p]) => ({
        id,
        label: p.label,
        token: p.token as string,
        keyId: p.keyId as string | null,
        help: p.help as string,
      })),
      connections: rows.map((c) => ({
        id: c.id,
        provider: c.provider,
        label: isProvider(c.provider) ? (PROVIDERS[c.provider].label as string) : c.provider,
        name: c.name,
        auto: Boolean(c.auto),
        lastError: c.lastError,
        checkedAt: c.checkedAt?.toISO() ?? null,
        domains: c.zoneList.map(({ name, active }) => ({ name, active })),
      })),
    })
  }
}
