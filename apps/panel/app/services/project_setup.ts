import Addon from '#models/addon'
import AddonLink from '#models/addon_link'
import Project from '#models/project'
import Server from '#models/server'
import {
  ADDON_KINDS,
  generateSecrets,
  isKind,
  namesFor,
  provision,
  uniqueAddonSlug,
} from '#services/addons'
import { normalizeRepoUrl, uniqueSlug } from '#services/builds'
import { assertRoom, startingLimits } from '#services/customer_limits'

/**
 * Creating projects and add-ons, shared by project.create, addon.create and
 * the template catalogue (M18), so every path applies the same checks.
 */

export async function createProject(
  input: {
    name: string
    repoUrl: string
    branch: string
    serverId: string
    rootDir?: string
    gitToken?: string
    customerId?: string
    /** A catalogue app (M18 part 2): no repository, the agent runs its image. */
    app?: { id: string; containerPort: number }
  },
  actorId: number | null
) {
  const server = await Server.find(input.serverId)
  if (!server) throw new Error('Server not found')
  let limits = {}
  if (input.customerId) {
    limits = await startingLimits(input.customerId)
    await assertRoom(input.customerId, { projects: 1, copies: 1, ...limits })
  }
  const project = new Project()
  project.merge({
    name: input.name,
    slug: await uniqueSlug(input.name),
    repoUrl: input.app ? '' : normalizeRepoUrl(input.repoUrl)!,
    branch: input.branch,
    rootDir: input.rootDir ?? '',
    serverId: server.id,
    createdById: actorId,
    customerId: input.customerId ?? null,
    ...(input.app ? { app: input.app.id, containerPort: input.app.containerPort } : {}),
    ...limits,
  })
  project.rotateWebhookSecret()
  project.setGitToken(input.gitToken || null)
  await project.save()
  return { project, server }
}

export async function createAddon(
  input: {
    name: string
    kind: string
    serverId: string
    version?: string
    memoryMb?: number
    customerId?: string
  },
  ctx: { operationId: string; actorId: number | null }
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
    createdById: ctx.actorId,
  })
  addon.setSecrets(generateSecrets(input.kind))
  await addon.save()
  await provision(addon, ctx.operationId, false)
  return { addon, server }
}

/** Link an add-on to a project of the same server and owner. */
export async function linkAddon(addon: Addon, project: Project, prefix = '') {
  if (project.serverId !== addon.serverId) {
    throw new Error('The add-on and the project must be on the same server')
  }
  if ((addon.customerId ?? null) !== (project.customerId ?? null)) {
    throw new Error('The add-on and the project must belong to the same hosting customer')
  }
  const link = new AddonLink()
  link.merge({ addonId: addon.id, projectId: project.id, prefix })
  await link.save()
  return link
}
