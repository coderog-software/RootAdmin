import vine from '@vinejs/vine'
import Server from '#models/server'
import Project from '#models/project'
import { defineOperation } from '#app/operations/registry'
import { MAX_REPLICAS } from '#services/deploys'
import { joinMesh, leaveMesh, meshStatus, setProjectServers, setupRegistry } from '#services/fleet'

/**
 * Fleet operations (M16 part 2): the WireGuard mesh between servers, the
 * private registry on it, and which servers a project's copies run on.
 * Agents only act on these with "fleet": {"enabled": true} in their config.
 */

const serverField = { name: 'serverId', label: 'Server', type: 'server' } as const

async function findServer(id: string) {
  const server = await Server.find(id)
  if (!server) throw new Error('Server not found')
  return server
}

defineOperation({
  name: 'fleet.mesh.join',
  version: 1,
  title: 'Join a server to the mesh',
  description:
    'The agent creates a WireGuard interface (ra-mesh) with a private 10.88.0.x address, and every mesh server gets the new peer. Peers reach it on the endpoint: its public IPv4 and the WireGuard UDP port (default: the address its agent connects from, port 51888). Open that UDP port between servers. Needs wireguard-tools on the server.',
  scope: 'servers:write',
  minRole: 'admin',
  risk: 'high',
  input: vine.create({
    serverId: vine.string().uuid(),
    endpoint: vine
      .string()
      .trim()
      .maxLength(21)
      .regex(/^\d{1,3}(\.\d{1,3}){3}:\d{1,5}$/)
      .optional(),
  }),
  fields: [
    serverField,
    {
      name: 'endpoint',
      label: 'Endpoint',
      type: 'text',
      optional: true,
      help: "e.g. 203.0.113.7:51888. The panel's own server always needs it.",
    },
  ],
  idempotent: true,
  maxAttempts: 1,
  timeoutMs: 10 * 60_000,
  async run(input: { serverId: string; endpoint?: string }, ctx) {
    return joinMesh(await findServer(input.serverId), input.endpoint, ctx.operationId)
  },
})

defineOperation({
  name: 'fleet.mesh.leave',
  version: 1,
  title: 'Take a server out of the mesh',
  description:
    'Removes the server from every peer list. Refused while it runs the registry or copies of a project.',
  scope: 'servers:write',
  minRole: 'admin',
  risk: 'high',
  input: vine.create({ serverId: vine.string().uuid() }),
  fields: [serverField],
  idempotent: true,
  maxAttempts: 1,
  timeoutMs: 10 * 60_000,
  async run(input: { serverId: string }, ctx) {
    return leaveMesh(await findServer(input.serverId), ctx.operationId)
  },
})

defineOperation({
  name: 'fleet.mesh.status',
  version: 1,
  title: 'Check the mesh',
  description:
    'Asks each mesh server for its WireGuard peers and when each last completed a handshake. Read-only.',
  scope: 'servers:read',
  minRole: 'viewer',
  risk: 'low',
  input: vine.create({}),
  fields: [],
  idempotent: true,
  maxAttempts: 1,
  timeoutMs: 5 * 60_000,
  run: (_input: Record<string, never>, ctx) => meshStatus(ctx.operationId),
})

defineOperation({
  name: 'fleet.registry.setup',
  version: 1,
  title: 'Set up the private registry',
  description:
    "Runs an image registry on a mesh server, listening only on its mesh address with TLS. Only servers holding a client certificate from the panel's registry CA can push or pull; every mesh server gets one. Run again to move it or renew its certificates.",
  scope: 'servers:write',
  minRole: 'admin',
  risk: 'high',
  input: vine.create({ serverId: vine.string().uuid() }),
  fields: [serverField],
  idempotent: true,
  maxAttempts: 1,
  timeoutMs: 15 * 60_000,
  async run(input: { serverId: string }, ctx) {
    return setupRegistry(await findServer(input.serverId), ctx.operationId)
  },
})

defineOperation({
  name: 'project.servers.set',
  version: 1,
  title: 'Run a project on several servers',
  description:
    "Sets the extra servers production copies also run on. Copies are spread over the project's server and these, images come from the private registry, and the project's edge balances over all of them across the mesh. Takes effect on the next deploy or scale. Projects with linked add-ons stay on one server.",
  scope: 'projects:write',
  minRole: 'member',
  risk: 'medium',
  input: vine.create({
    projectId: vine.string().uuid(),
    serverIds: vine.array(vine.string().uuid()).maxLength(MAX_REPLICAS - 1),
  }),
  fields: [
    { name: 'projectId', label: 'Project id', type: 'text' },
    { name: 'serverIds', label: 'Extra servers (JSON list of ids)', type: 'json' },
  ],
  idempotent: true,
  maxAttempts: 1,
  async run(input: { projectId: string; serverIds: string[] }) {
    const project = await Project.find(input.projectId)
    if (!project) throw new Error('Project not found')
    return setProjectServers(project, input.serverIds)
  },
})
