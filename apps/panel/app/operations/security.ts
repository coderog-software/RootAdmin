import vine from '@vinejs/vine'
import { DateTime } from 'luxon'
import Domain from '#models/domain'
import ServerSecurity from '#models/server_security'
import { applyEdge } from '#services/edge'
import { type Protection, isActive, protectionError } from '#services/edge_protection'
import { defineOperation } from '#app/operations/registry'
import { runOnServer } from '#services/server_jobs'
import {
  FIREWALL_ACTIONS,
  FIREWALL_PROTOS,
  type FirewallRule,
  type SecurityReport,
  findingsFor,
  isSource,
  scoreFor,
} from '#services/security_findings'

/** Security centre, part 1 (M15): scans and managed firewall rules. */

const serverField = { name: 'serverId', label: 'Server', type: 'server' } as const

defineOperation({
  name: 'server.security.scan',
  version: 1,
  title: 'Scan server security',
  description:
    'Reads SSH settings and the last 24 hours of SSH logins, waiting package updates and the firewall, then lists what to fix. Changes nothing on the server.',
  scope: 'servers:read',
  minRole: 'member',
  risk: 'low',
  input: vine.create({ serverId: vine.string().uuid() }),
  fields: [serverField],
  idempotent: true,
  maxAttempts: 1,
  timeoutMs: 5 * 60_000,
  async run(input: { serverId: string }, ctx) {
    const report = (await runOnServer(
      input.serverId,
      'security.scan',
      {},
      ctx.operationId,
      4 * 60_000
    )) as unknown as SecurityReport
    const findings = findingsFor(report)
    const row = await ServerSecurity.for(input.serverId)
    const before = new Set(row.findingList.map((f) => f.id))
    row.merge({
      report: JSON.stringify(report),
      findings: JSON.stringify(findings),
      score: scoreFor(findings),
      scannedAt: DateTime.now(),
    })
    await row.save()

    const fresh = findings.filter((f) => f.severity === 'critical' && !before.has(f.id))
    if (fresh.length) {
      const { emit } = await import('#services/alerts')
      await emit(
        'security.issue',
        `server:${input.serverId}`,
        input.serverId,
        fresh.map((f) => f.title).join('; ')
      )
    }
    return {
      score: row.score,
      critical: findings.filter((f) => f.severity === 'critical').length,
      warnings: findings.filter((f) => f.severity === 'warning').length,
      findings: findings.map((f) => f.title),
    }
  },
})

defineOperation({
  name: 'server.firewall.set',
  version: 1,
  title: 'Set firewall rules',
  description:
    'Replaces the firewall rules RootAdmin manages on a server (ufw) and turns the firewall on, denying other incoming traffic. SSH always stays open, and rules added by hand are left alone. The agent must have firewall.enabled in agent.json.',
  scope: 'servers:write',
  minRole: 'admin',
  risk: 'high',
  input: vine.create({
    serverId: vine.string().uuid(),
    rules: vine
      .array(
        vine.object({
          port: vine.number().withoutDecimals().min(1).max(65535),
          proto: vine.enum(FIREWALL_PROTOS),
          from: vine.string().trim().maxLength(50),
          action: vine.enum(FIREWALL_ACTIONS),
        })
      )
      .maxLength(100),
  }),
  fields: [serverField],
  idempotent: false,
  maxAttempts: 1,
  timeoutMs: 6 * 60_000,
  async run(input: { serverId: string; rules: FirewallRule[] }, ctx) {
    for (const r of input.rules) {
      if (!isSource(r.from))
        throw new Error(`"${r.from}" is not any, an IP address or a CIDR block`)
    }
    const seen = new Set<string>()
    const rules = input.rules.filter((r) => {
      const k = `${r.action} ${r.proto} ${r.from} ${r.port}`
      if (seen.has(k)) return false
      seen.add(k)
      return true
    })
    const out = await runOnServer(
      input.serverId,
      'firewall.apply',
      { rules },
      ctx.operationId,
      5 * 60_000
    )
    const row = await ServerSecurity.for(input.serverId)
    row.merge({ firewallRules: JSON.stringify(rules), firewallAppliedAt: DateTime.now() })
    await row.save()
    return out
  },
})

const ipList = () => vine.array(vine.string().trim().maxLength(50)).maxLength(200)

defineOperation({
  name: 'domain.protect.set',
  version: 1,
  title: 'Protect a domain',
  description:
    'Filters requests to a domain at the edge before they reach the app: allow or deny lists of addresses, blocked paths (such as /.env), a request size limit, security headers, and a rate limit that blocks an address for a while when it sends too many requests a minute. Plain Caddy, applied by the agent.',
  scope: 'servers:write',
  minRole: 'admin',
  risk: 'high',
  input: vine.create({
    hostname: vine.string().trim().toLowerCase().maxLength(253),
    allowIps: ipList(),
    denyIps: ipList(),
    blockPaths: vine.array(vine.string().trim().maxLength(201)).maxLength(50),
    maxBodyMb: vine.number().withoutDecimals().min(0).max(1024),
    securityHeaders: vine.boolean(),
    rateLimit: vine.number().withoutDecimals().min(0).max(100000),
    banMinutes: vine.number().withoutDecimals().min(1).max(1440),
  }),
  fields: [
    { name: 'hostname', label: 'Domain', type: 'text' },
    { name: 'securityHeaders', label: 'Security headers', type: 'boolean' },
  ],
  idempotent: true,
  maxAttempts: 1,
  timeoutMs: 90_000,
  async run(input: Protection & { hostname: string }, ctx) {
    const { hostname, ...protection } = input
    const domain = await Domain.findBy('hostname', hostname)
    if (!domain) throw new Error(`No domain ${hostname}`)
    const unique = (xs: string[]) => [...new Set(xs.filter(Boolean))]
    const next: Protection = {
      ...protection,
      allowIps: unique(protection.allowIps),
      denyIps: unique(protection.denyIps),
      blockPaths: unique(protection.blockPaths),
    }
    const problem = protectionError(next)
    if (problem) throw new Error(problem)
    const before = domain.protection
    domain.protection = isActive(next) ? JSON.stringify(next) : null
    await domain.save()
    try {
      await applyEdge(domain.serverId, ctx.operationId)
    } catch (error) {
      domain.protection = before
      await domain.save()
      throw error
    }
    return { hostname: domain.hostname, protected: isActive(next) }
  },
})

defineOperation({
  name: 'server.edge.bans',
  version: 1,
  title: 'List blocked addresses',
  description:
    'Addresses the edge on a server is blocking right now because they went over a domain rate limit, and until when.',
  scope: 'servers:read',
  minRole: 'member',
  risk: 'low',
  input: vine.create({ serverId: vine.string().uuid() }),
  fields: [serverField],
  idempotent: true,
  maxAttempts: 1,
  run: (input: { serverId: string }, ctx) =>
    runOnServer(input.serverId, 'edge.bans', {}, ctx.operationId),
})
