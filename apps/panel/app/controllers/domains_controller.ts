import Domain from '#models/domain'
import Server from '#models/server'
import { actorFrom } from '#services/actor'
import { describe, operations } from '#app/operations/index'
import { denyRequest } from '#app/operations/policy'
import type { Json } from '#app/operations/present'
import type { HttpContext } from '@adonisjs/core/http'

const parse = (s: string | null) => (s ? (JSON.parse(s) as Record<string, Json>) : null)

/** Domains and TLS (M6). Changes go through domain.* operations. */
export default class DomainsController {
  async index(ctx: HttpContext) {
    const domains = await Domain.query().orderBy('hostname')
    const servers = await Server.query().orderBy('name')
    const names = new Map(servers.map((s) => [s.id, s.name]))
    const actor = actorFrom(ctx)
    return ctx.inertia.render('domains/index', {
      domains: domains.map((d) => ({
        id: d.id,
        hostname: d.hostname,
        upstream: d.upstream,
        serverId: d.serverId,
        serverName: names.get(d.serverId) ?? 'Unknown',
        status: d.status,
        lastError: d.lastError,
        dns: parse(d.dns),
        tls: parse(d.tls),
        appliedAt: d.appliedAt?.toISO() ?? null,
      })),
      servers: servers
        .filter((s) => s.status === 'online' || s.status === 'offline')
        .map((s) => ({ id: s.id, name: s.name })),
      catalog: operations
        .all()
        .filter((d) => d.name.startsWith('domain.') && denyRequest(d, actor) === null)
        .map(describe),
    })
  }
}
