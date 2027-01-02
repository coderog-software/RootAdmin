import vine from '@vinejs/vine'
import { DateTime } from 'luxon'
import Domain from '#models/domain'
import Server from '#models/server'
import { defineOperation } from '#app/operations/registry'
import { wantRecords } from '#services/dns'
import { runOnServer } from '#services/server_jobs'
import { HOSTNAME, applyEdge, checkDns, normalizeHostname, normalizeUpstream } from '#services/edge'

const hostnameRule = () => vine.string().trim().toLowerCase().maxLength(253).regex(HOSTNAME)

// Refuse public upstreams before the request is queued, not only when it runs.
const privateUpstream = vine.createRule((value, _options, field) => {
  if (typeof value !== 'string' || !normalizeUpstream(value)) {
    field.report(
      'The {{ field }} must be host:port on the server itself or a private network',
      'privateUpstream',
      field
    )
  }
})

/**
 * Domain operations (M6). The agent drives Caddy, which issues and renews
 * TLS certificates automatically (Let's Encrypt or ZeroSSL).
 */

const hostField = {
  name: 'hostname',
  label: 'Domain',
  type: 'text',
  help: 'e.g. app.example.com. Its DNS A record must point at the server; a connected DNS provider does that for you.',
} as const

defineOperation({
  name: 'domain.attach',
  version: 1,
  title: 'Attach a domain',
  description:
    'Routes a domain to an app on a server, with automatic HTTPS. Re-attaching updates the upstream.',
  scope: 'servers:write',
  minRole: 'member',
  risk: 'medium',
  input: vine.create({
    serverId: vine.string().uuid(),
    hostname: hostnameRule(),
    upstream: vine.string().trim().maxLength(120).use(privateUpstream()),
  }),
  fields: [
    { name: 'serverId', label: 'Server', type: 'server' },
    hostField,
    {
      name: 'upstream',
      label: 'Send traffic to',
      type: 'text',
      help: 'Address of the app on that server, e.g. 127.0.0.1:3000 (local or private network only)',
    },
  ],
  idempotent: true,
  maxAttempts: 2,
  timeoutMs: 90_000,
  async run(input: { serverId: string; hostname: string; upstream: string }, ctx) {
    const hostname = normalizeHostname(input.hostname)
    if (!hostname) throw new Error(`"${input.hostname}" is not a valid domain name`)
    const upstream = normalizeUpstream(input.upstream)
    if (!upstream) {
      throw new Error('Upstream must be host:port on the server itself or a private network')
    }
    const server = await Server.find(input.serverId)
    if (!server) throw new Error('Server not found')

    const existing = await Domain.findBy('hostname', hostname)
    if (existing && existing.serverId !== server.id) {
      throw new Error(`${hostname} is already attached to another server; detach it first`)
    }
    const domain = existing ?? new Domain()
    domain.merge({ hostname, upstream, serverId: server.id, status: 'pending' })
    if (!existing) domain.createdById = ctx.actor.id
    await domain.save()

    const applied = await applyEdge(server.id, ctx.operationId)
    const dns = await checkDns(domain)
    const records = dns.pointsToServer ? null : await wantRecords(hostname)
    return { hostname, upstream, server: server.name, applied, dns, records }
  },
})

defineOperation({
  name: 'domain.detach',
  version: 1,
  title: 'Detach a domain',
  description: 'Stops routing a domain. Visitors will no longer reach the app through it.',
  scope: 'servers:write',
  minRole: 'member',
  risk: 'high',
  input: vine.create({ hostname: hostnameRule() }),
  fields: [hostField],
  idempotent: true,
  maxAttempts: 2,
  timeoutMs: 90_000,
  async run(input: { hostname: string }, ctx) {
    const hostname = normalizeHostname(input.hostname)
    const domain = hostname ? await Domain.findBy('hostname', hostname) : null
    if (!domain) return { hostname: input.hostname, removed: false }
    const { serverId, upstream, createdById } = domain
    await domain.delete()
    try {
      await applyEdge(serverId, ctx.operationId)
    } catch (error) {
      // Caddy still serves it, so keep showing it, marked with the error.
      await Domain.create({
        hostname: domain.hostname,
        serverId,
        upstream,
        createdById,
        status: 'error',
        lastError: String((error as Error).message).slice(0, 1000),
      })
      throw error
    }
    return { hostname, removed: true }
  },
})

defineOperation({
  name: 'domain.check',
  version: 1,
  title: 'Check a domain',
  description: 'Checks DNS and the TLS certificate the server is serving for a domain. Read-only.',
  scope: 'servers:read',
  minRole: 'viewer',
  risk: 'low',
  input: vine.create({ hostname: hostnameRule() }),
  fields: [hostField],
  idempotent: true,
  maxAttempts: 1,
  async run(input: { hostname: string }, ctx) {
    const hostname = normalizeHostname(input.hostname)
    const domain = hostname ? await Domain.findBy('hostname', hostname) : null
    if (!domain) throw new Error(`${input.hostname} is not attached`)
    const dns = await checkDns(domain)
    let tls: Record<string, unknown>
    try {
      tls = await runOnServer(
        domain.serverId,
        'edge.status',
        { host: domain.hostname },
        ctx.operationId
      )
    } catch (error) {
      tls = { error: String((error as Error).message) }
    }
    domain.tls = JSON.stringify({ ...tls, checkedAt: DateTime.now().toISO() })
    await domain.save()
    return { hostname, dns, tls }
  },
})
