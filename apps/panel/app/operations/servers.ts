import vine from '@vinejs/vine'
import { defineOperation } from '#app/operations/registry'
import { runOnServer } from '#services/server_jobs'

/**
 * Server operations (M4). Each one becomes a job that the server's agent
 * picks up over its outbound connection. The agent re-checks everything:
 * service actions only work for services listed in its local config.
 */

// systemd unit names: letters, digits and a few separators. No paths, no options.
const serviceName = () =>
  vine
    .string()
    .trim()
    .maxLength(100)
    .regex(/^[A-Za-z0-9][A-Za-z0-9@._-]*$/)

const serverField = { name: 'serverId', label: 'Server', type: 'server' } as const
const serviceField = {
  name: 'service',
  label: 'Service',
  type: 'text',
  help: 'systemd unit, e.g. nginx or postgresql',
} as const

defineOperation({
  name: 'server.ping',
  version: 1,
  title: 'Ping a server',
  description: 'Checks that the agent on a server answers, and how fast.',
  scope: 'servers:read',
  minRole: 'viewer',
  risk: 'low',
  input: vine.create({ serverId: vine.string().uuid() }),
  fields: [serverField],
  idempotent: true,
  maxAttempts: 1,
  async run(input: { serverId: string }, ctx) {
    const started = Date.now()
    const out = await runOnServer(input.serverId, 'ping', {}, ctx.operationId)
    return { ...out, roundTripMs: Date.now() - started }
  },
})

defineOperation({
  name: 'server.service.status',
  version: 1,
  title: 'Check a service',
  description: 'Asks systemd whether a service is running on a server. Read-only.',
  scope: 'servers:read',
  minRole: 'viewer',
  risk: 'low',
  input: vine.create({ serverId: vine.string().uuid(), service: serviceName() }),
  fields: [serverField, serviceField],
  idempotent: true,
  maxAttempts: 1,
  run: (input: { serverId: string; service: string }, ctx) =>
    runOnServer(input.serverId, 'service.status', { service: input.service }, ctx.operationId),
})

defineOperation({
  name: 'server.service.restart',
  version: 1,
  title: 'Restart a service',
  description:
    'Restarts a systemd service. The agent only allows services listed in its own config.',
  scope: 'servers:write',
  minRole: 'member',
  risk: 'high',
  input: vine.create({ serverId: vine.string().uuid(), service: serviceName() }),
  fields: [serverField, serviceField],
  idempotent: false,
  timeoutMs: 90_000,
  run: (input: { serverId: string; service: string }, ctx) =>
    runOnServer(
      input.serverId,
      'service.restart',
      { service: input.service },
      ctx.operationId,
      75_000
    ),
})

defineOperation({
  name: 'server.docker.install',
  version: 1,
  title: 'Install Docker',
  description:
    "Installs Docker (the system's docker.io package) on a server that runs without it, and turns on container work there: builds, container apps and databases. Docker is optional in RootAdmin and off by default. The agent must have docker.manage in agent.json (the installer sets it), and restarts itself afterwards.",
  scope: 'servers:write',
  minRole: 'admin',
  risk: 'high',
  input: vine.create({ serverId: vine.string().uuid() }),
  fields: [serverField],
  idempotent: true,
  maxAttempts: 1,
  timeoutMs: 16 * 60_000,
  run: (input: { serverId: string }, ctx) =>
    runOnServer(input.serverId, 'docker.install', {}, ctx.operationId, 15 * 60_000),
})
