import Server from '#models/server'
import ServerSecurity from '#models/server_security'
import Domain from '#models/domain'
import Build from '#models/build'
import Project from '#models/project'
import { buildToScan, inventoryOf, scanBuildsEnabled, scanOf } from '#services/vuln_scan'
import { COMMON_PROBES, isActive, parseProtection } from '#services/edge_protection'
import type { Json } from '#app/operations/present'
import { mtlsOffer, mtlsRequired } from '#services/agent_tls'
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
      scanBuilds: await scanBuildsEnabled(),
      projects: await projectScans(),
      agentMtls: await agentMtls(servers),
    })
  }

  /** GET /security/builds/:id: the vulnerability check of one build. */
  async build(ctx: HttpContext) {
    const build = await Build.findOrFail(ctx.params.id)
    const project = await Project.findOrFail(build.projectId)
    const scan = scanOf(build)
    const inv = inventoryOf(build)
    return ctx.inertia.render('security/build', {
      project: { id: project.id, name: project.name },
      build: {
        id: build.id,
        number: build.number,
        commit: build.commitSha?.slice(0, 12) ?? null,
        finishedAt: build.finishedAt?.toISO() ?? null,
        hasInventory: !!inv,
        appPackages: inv?.app.length ?? 0,
        osPackages: inv?.osPackages.length ?? 0,
      },
      scan,
    })
  }
}

/** Each project's build to watch (live in production, else latest) and its last check. */
async function projectScans() {
  const projects = await Project.query().orderBy('name')
  const out = []
  for (const p of projects) {
    const b = await buildToScan(p.id)
    const scan = b ? scanOf(b) : null
    out.push({
      id: p.id,
      name: p.name,
      build: b ? { id: b.id, number: b.number, hasInventory: !!b.inventory } : null,
      scannedAt: scan?.scannedAt ?? null,
      packages: scan?.packages ?? null,
      counts: scan?.counts ?? null,
    })
  }
  return out
}

/** Agent mutual TLS (M15 part 6): is it on, and which servers use it. */
async function agentMtls(servers: Server[]) {
  const offer = await mtlsOffer()
  return {
    url: offer?.url ?? null,
    pin: offer?.pin ?? null,
    required: await mtlsRequired(),
    servers: servers
      .filter((s) => s.enrolledAt && !s.disabledAt)
      .map((s) => ({
        id: s.id,
        name: s.name,
        status: s.status,
        mtls: Boolean(s.agentCertPin),
        expiresAt: s.agentCertExpiresAt?.toISO() ?? null,
      })),
  }
}
