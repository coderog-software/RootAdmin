import vine from '@vinejs/vine'
import Addon from '#models/addon'
import AddonLink from '#models/addon_link'
import Project from '#models/project'
import Server from '#models/server'
import { defineOperation } from '#app/operations/registry'
import {
  ADDON_KINDS,
  ADDON_TIMEOUT_MS,
  KIND_NAMES,
  PREFIX,
  envNames,
  generateSecrets,
  isKind,
  namesFor,
  provision,
  uniqueAddonSlug,
} from '#services/addons'
import { runOnServer } from '#services/server_jobs'
import { assertRoom, startingLimits } from '#services/customer_limits'
import { denyCustomer } from '#app/operations/policy'

/** Databases, caches and S3 storage (M10). */

defineOperation({
  name: 'addon.create',
  version: 1,
  title: 'Create a database or storage add-on',
  description:
    'Starts PostgreSQL, MySQL, MariaDB, Redis, Valkey or S3-compatible storage on a server. It is only reachable from apps on that server; credentials are generated and stored encrypted.',
  scope: 'databases:write',
  minRole: 'member',
  risk: 'medium',
  input: vine.create({
    name: vine.string().trim().minLength(2).maxLength(80),
    kind: vine.enum(KIND_NAMES),
    serverId: vine.string().uuid(),
    version: vine.string().trim().maxLength(16).optional(),
    memoryMb: vine
      .number()
      .withoutDecimals()
      .min(64)
      .max(1024 * 1024)
      .optional(),
    customerId: vine.string().uuid().optional(),
  }),
  fields: [
    { name: 'name', label: 'Name', type: 'text', help: 'e.g. shop-db' },
    { name: 'kind', label: 'Type', type: 'select', options: KIND_NAMES },
    { name: 'serverId', label: 'Server', type: 'server' },
    {
      name: 'version',
      label: 'Version',
      type: 'text',
      optional: true,
      help: 'Leave empty for the newest. PostgreSQL: 18, 17 or 16.',
    },
    {
      name: 'memoryMb',
      label: 'Memory limit (MB)',
      type: 'text',
      optional: true,
      help: 'Leave empty for no limit.',
    },
    {
      name: 'customerId',
      label: 'Hosting customer id',
      type: 'text',
      optional: true,
      help: "Counts against that customer's package (admins only).",
    },
  ],
  authorize: denyCustomer,
  idempotent: false,
  maxAttempts: 1,
  timeoutMs: ADDON_TIMEOUT_MS,
  async run(
    input: {
      name: string
      kind: string
      serverId: string
      version?: string
      memoryMb?: number
      customerId?: string
    },
    ctx
  ) {
    if (!isKind(input.kind)) throw new Error('Unknown add-on type')
    const spec = ADDON_KINDS[input.kind]
    const version = input.version || spec.versions[0]
    if (!(spec.versions as readonly string[]).includes(version)) {
      throw new Error(`${spec.label} version must be one of ${spec.versions.join(', ')}`)
    }
    const server = await Server.find(input.serverId)
    if (!server) throw new Error('Server not found')
    let memoryMb = input.memoryMb ?? null
    if (input.customerId) {
      const starting = await startingLimits(input.customerId)
      memoryMb ??= starting.memoryMb
      await assertRoom(input.customerId, { addons: 1, memoryMb })
    }
    const slug = await uniqueAddonSlug(input.name)
    const addon = new Addon()
    addon.merge({
      serverId: server.id,
      name: input.name,
      slug,
      kind: input.kind,
      version,
      container: `ra-addon-${slug}`,
      port: spec.port,
      ...namesFor(input.kind, slug),
      memoryMb,
      customerId: input.customerId ?? null,
      status: 'creating',
      operationId: ctx.operationId,
      createdById: ctx.actor.id,
    })
    addon.setSecrets(generateSecrets(input.kind))
    await addon.save()
    await provision(addon, ctx.operationId, false)
    return {
      addonId: addon.id,
      host: addon.container,
      port: addon.port,
      server: server.name,
      variables: envNames(input.kind),
    }
  },
})

defineOperation({
  name: 'addon.restart',
  version: 1,
  title: 'Restart an add-on',
  description:
    'Replaces the add-on container with a fresh one. Data is kept. Use it after a failed start.',
  scope: 'databases:write',
  minRole: 'member',
  risk: 'medium',
  input: vine.create({ addonId: vine.string().uuid() }),
  fields: [{ name: 'addonId', label: 'Add-on id', type: 'text' }],
  idempotent: true,
  maxAttempts: 2,
  timeoutMs: ADDON_TIMEOUT_MS,
  async run(input: { addonId: string }, ctx) {
    const addon = await Addon.find(input.addonId)
    if (!addon) throw new Error('Add-on not found')
    await provision(addon, ctx.operationId, true)
    return { addonId: addon.id, status: addon.status }
  },
})

defineOperation({
  name: 'addon.link',
  version: 1,
  title: 'Connect an add-on to a project',
  description:
    'Adds the connection variables (DATABASE_URL, REDIS_URL or S3_*) to the project. Takes effect on the next deploy.',
  scope: 'databases:write',
  minRole: 'member',
  risk: 'medium',
  input: vine.create({
    addonId: vine.string().uuid(),
    projectId: vine.string().uuid(),
    prefix: vine.string().trim().toUpperCase().regex(PREFIX).optional(),
  }),
  fields: [
    { name: 'addonId', label: 'Add-on id', type: 'text' },
    { name: 'projectId', label: 'Project id', type: 'text' },
    {
      name: 'prefix',
      label: 'Variable prefix',
      type: 'text',
      optional: true,
      help: 'Only needed to link two of a kind, e.g. CACHE gives CACHE_REDIS_URL.',
    },
  ],
  idempotent: true,
  // Its checks are deterministic: retrying would only fail again later.
  maxAttempts: 1,
  async run(input: { addonId: string; projectId: string; prefix?: string }) {
    const addon = await Addon.find(input.addonId)
    if (!addon) throw new Error('Add-on not found')
    const project = await Project.find(input.projectId)
    if (!project) throw new Error('Project not found')
    if (project.serverId !== addon.serverId) {
      throw new Error('The add-on and the project must be on the same server')
    }
    // Never hand one hosting customer's database to another (M17).
    if ((addon.customerId ?? null) !== (project.customerId ?? null)) {
      throw new Error('The add-on and the project must belong to the same hosting customer')
    }
    const prefix = input.prefix ?? ''
    const names = (kind: string, p: string) =>
      isKind(kind) ? envNames(kind).map((n) => (p ? `${p}_${n}` : n)) : []
    const mine = new Set(names(addon.kind, prefix))
    const others = await AddonLink.query()
      .where('project_id', project.id)
      .whereNot('addon_id', addon.id)
    for (const other of others) {
      const o = await Addon.find(other.addonId)
      const clash = o && names(o.kind, other.prefix).find((n) => mine.has(n))
      if (clash) {
        throw new Error(`${clash} already comes from ${o.name}; choose a variable prefix`)
      }
    }
    const link =
      (await AddonLink.query()
        .where('project_id', project.id)
        .where('addon_id', addon.id)
        .first()) ?? new AddonLink()
    link.merge({ addonId: addon.id, projectId: project.id, prefix })
    await link.save()
    return { project: project.name, addon: addon.name, variables: [...mine] }
  },
})

defineOperation({
  name: 'addon.unlink',
  version: 1,
  title: 'Disconnect an add-on from a project',
  description:
    'Removes its connection variables from the project from the next deploy. The add-on and its data stay.',
  scope: 'databases:write',
  minRole: 'member',
  risk: 'medium',
  input: vine.create({ addonId: vine.string().uuid(), projectId: vine.string().uuid() }),
  fields: [
    { name: 'addonId', label: 'Add-on id', type: 'text' },
    { name: 'projectId', label: 'Project id', type: 'text' },
  ],
  idempotent: true,
  async run(input: { addonId: string; projectId: string }) {
    const removed = await AddonLink.query()
      .where('project_id', input.projectId)
      .where('addon_id', input.addonId)
      .delete()
    return { unlinked: Number(removed[0] ?? 0) > 0 }
  },
})

defineOperation({
  name: 'addon.delete',
  version: 1,
  title: 'Delete an add-on',
  description:
    'Stops and removes the add-on. Its data volume is kept unless you also choose to delete the data, which cannot be undone.',
  scope: 'databases:write',
  minRole: 'admin',
  risk: 'high',
  input: vine.create({
    addonId: vine.string().uuid(),
    deleteData: vine.boolean().optional(),
  }),
  fields: [
    { name: 'addonId', label: 'Add-on id', type: 'text' },
    {
      name: 'deleteData',
      label: 'Also delete all data',
      type: 'boolean',
      optional: true,
      help: 'Permanent. Leave off to keep the volume for a later restore.',
    },
  ],
  idempotent: true,
  maxAttempts: 1,
  async run(input: { addonId: string; deleteData?: boolean }, ctx) {
    const addon = await Addon.find(input.addonId)
    if (!addon) throw new Error('Add-on not found')
    const links = await AddonLink.query().where('addon_id', addon.id)
    if (links.length) {
      throw new Error(`Disconnect it from ${links.length} project(s) first`)
    }
    await runOnServer(
      addon.serverId,
      'addon.remove',
      { name: addon.container, deleteData: !!input.deleteData },
      ctx.operationId,
      150_000
    )
    await addon.delete()
    return { deleted: addon.name, dataDeleted: !!input.deleteData }
  },
})
