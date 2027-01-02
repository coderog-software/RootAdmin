import { suspendedProjects } from '#services/customer_limits'
import { isIP } from 'node:net'
import { promises as dnsPromises } from 'node:dns'
import { DateTime } from 'luxon'
import Domain from '#models/domain'
import Server from '#models/server'
import Project from '#models/project'
import Deployment from '#models/deployment'
import { runOnServer } from '#services/server_jobs'
import MailServer from '#models/mail_server'
import { serverAddress } from '#services/mail_dns'
import { mailSettings } from '#services/mail_settings'
import { parseProtection, toAgent } from '#services/edge_protection'

/**
 * Domains and TLS (M6). The panel keeps the desired routes; the agent on
 * each server applies the full set to Caddy, which obtains and renews
 * certificates itself. Applying the whole set every time makes it
 * idempotent and self-healing.
 */

// RFC 1123 hostname with at least two labels. No wildcards, no trailing dot.
export const HOSTNAME =
  /^(?=.{4,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/

export function normalizeHostname(raw: string): string | null {
  const h = raw.trim().toLowerCase().replace(/\.$/, '')
  return HOSTNAME.test(h) && !isIP(h) ? h : null
}

/**
 * Upstreams must be on the server itself or a private network, so the
 * edge can never be turned into an open proxy to the internet.
 */
export function normalizeUpstream(raw: string): string | null {
  const m = /^(localhost|\[[0-9a-f:]+\]|[0-9.]+):(\d{1,5})$/i.exec(raw.trim())
  if (!m) return null
  const port = Number(m[2])
  if (port < 1 || port > 65535) return null
  const host = m[1].toLowerCase().replace(/^\[|\]$/g, '')
  if (host === 'localhost' || host === '::1') return `${m[1].toLowerCase()}:${port}`
  if (isIP(host) !== 4) return null
  const [a, b] = host.split('.').map(Number)
  const loopback = a === 127
  const private4 = a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)
  return loopback || private4 ? `${host}:${port}` : null
}

/** Push every domain of a server to its agent. */
export async function applyEdge(serverId: string, operationId: string) {
  const domains = await Domain.query().where('server_id', serverId).orderBy('hostname')
  const projectIds = [...new Set(domains.map((d) => d.projectId).filter((id) => id !== null))]
  const projects = projectIds.length ? await Project.query().whereIn('id', projectIds) : []
  const health = new Map(projects.map((p) => [p.id, p.healthPath]))
  // Hostnames of sleeping deployments go to the agent's wake page (M16).
  const hosts = domains.map((d) => d.hostname)
  const asleep = hosts.length
    ? await Deployment.query()
        .whereIn('hostname', hosts)
        .where('status', 'active')
        .whereNotNull('sleeping_at')
    : []
  const sleeping = new Set(asleep.map((d) => d.hostname))
  // A suspended customer's hostnames show the suspended page (M17).
  const suspended = await suspendedProjects(projectIds)
  const routes: Record<string, unknown>[] = domains.map((d) => {
    const protect = toAgent(parseProtection(d.protection))
    // Several copies (M16): Caddy balances over them and skips unhealthy ones.
    const upstreams = d.upstream.split(' ').filter(Boolean)
    const many = upstreams.length > 1
    const healthPath = many && d.projectId ? health.get(d.projectId) : null
    return {
      host: d.hostname,
      upstream: upstreams[0],
      ...(many ? { upstreams } : {}),
      ...(healthPath ? { health_path: healthPath } : {}),
      ...(protect ? { protect } : {}),
      ...(d.projectId && suspended.has(d.projectId)
        ? { suspended: true }
        : sleeping.has(d.hostname)
          ? { sleeping: true }
          : {}),
    }
  })
  // The mail server's name (M21): Caddy gets the certificate for it.
  const mail = await MailServer.findBy('server_id', serverId)
  if (mail && mail.status !== 'off' && !hosts.includes(mail.hostname)) {
    routes.push({
      host: mail.hostname,
      mail: true,
      ...(mailSettings(mail).webmail ? { webmail: true } : {}),
    })
  }
  try {
    const out = await runOnServer(serverId, 'edge.apply', { routes }, operationId, 60_000)
    await Domain.query()
      .where('server_id', serverId)
      .update({
        status: 'active',
        last_error: null,
        applied_at: DateTime.now().toSQL({ includeOffset: false }),
      })
    return out
  } catch (error) {
    await Domain.query()
      .where('server_id', serverId)
      .update({ status: 'error', last_error: String((error as Error).message).slice(0, 1000) })
    throw error
  }
}

/** Does the hostname resolve to the server? Uses the address the agent connects from. */
export async function checkDns(domain: Domain) {
  const dns = new dnsPromises.Resolver({ timeout: 3000, tries: 2 })
  const server = await Server.find(domain.serverId)
  const settle = <T>(p: Promise<T>) => p.catch(() => [] as unknown as T)
  const [a, aaaa, cname] = await Promise.all([
    settle(dns.resolve4(domain.hostname)),
    settle(dns.resolve6(domain.hostname)),
    settle(dns.resolveCname(domain.hostname)),
  ])
  const ip =
    (server && (await serverAddress(server))) ?? server?.remoteIp?.replace(/^::ffff:/, '') ?? null
  const before = domain.dns ? (JSON.parse(domain.dns) as { addedAt?: string }) : {}
  const result = {
    a,
    aaaa,
    cname,
    expected: ip,
    pointsToServer: ip ? [...a, ...aaaa].includes(ip) : null,
    checkedAt: DateTime.now().toISO(),
    // When the panel added the record at the DNS provider.
    ...(before.addedAt ? { addedAt: before.addedAt } : {}),
  }
  domain.dns = JSON.stringify(result)
  await domain.save()
  return result
}
