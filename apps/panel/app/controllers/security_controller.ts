import Server from '#models/server'
import ServerSecurity from '#models/server_security'
import Domain from '#models/domain'
import { COMMON_PROBES, isActive, parseProtection } from '#services/edge_protection'
import type { Json } from '#app/operations/present'
import type { HttpContext } from '@adonisjs/core/http'

/** Security centre (M15): per-server scan results and firewall rules. */
export default class SecurityController {
  async index(ctx: HttpContext) {
    const servers = await Server.query().orderBy('name')
    const rows = await ServerSecurity.query().whereIn(
      'server_id',
      servers.map((s) => s.id)
    )
    const byServer = new Map(rows.map((r) => [r.serverId, r]))
    const wanted = String(ctx.request.qs().server ?? '')
    const selected = servers.find((s) => s.id === wanted) ?? servers[0] ?? null
    const row = selected ? byServer.get(selected.id) : undefined
    const domains = selected
      ? await Domain.query().where('server_id', selected.id).orderBy('hostname')
      : []

    return ctx.inertia.render('security/index', {
      servers: servers.map((s) => {
        const r = byServer.get(s.id)
        const findings = r?.findingList ?? []
        return {
          id: s.id,
          name: s.name,
          status: s.status,
          score: r?.score ?? null,
          scannedAt: r?.scannedAt?.toISO() ?? null,
          critical: findings.filter((f) => f.severity === 'critical').length,
          warnings: findings.filter((f) => f.severity === 'warning').length,
        }
      }),
      selected: selected
        ? {
            id: selected.id,
            name: selected.name,
            score: row?.score ?? null,
            scannedAt: row?.scannedAt?.toISO() ?? null,
            findings: row?.findingList ?? [],
            report: (row?.reportData ?? null) as Json,
            rules: row?.ruleList ?? [],
            firewallAppliedAt: row?.firewallAppliedAt?.toISO() ?? null,
            domains: domains.map((d) => {
              const protection = parseProtection(d.protection)
              return {
                hostname: d.hostname,
                status: d.status,
                active: isActive(protection),
                protection,
              }
            }),
          }
        : null,
      commonProbes: COMMON_PROBES,
    })
  }
}
