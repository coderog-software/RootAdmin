import Addon from '#models/addon'
import AddonLink from '#models/addon_link'
import Domain from '#models/domain'
import EnvVar from '#models/env_var'
import Project from '#models/project'
import type { HttpContext } from '@adonisjs/core/http'

/**
 * Read-only views of projects, add-ons and domains for tools such as the
 * Terraform provider (M18). Changes still go through operations, so the same
 * roles, policies, approvals and audit trail apply.
 *
 * Never returned: env var values, git tokens, webhook secrets, add-on
 * passwords. Env vars carry `version` (when the value last changed) instead,
 * so a tool can tell that someone changed a value without reading it.
 */

const iso = (d: { toISO(): string | null } | null | undefined) => d?.toISO() ?? null

function presentProject(p: Project, env: EnvVar[], links: AddonLink[]) {
  return {
    id: p.id,
    name: p.name,
    slug: p.slug,
    repoUrl: p.repoUrl,
    branch: p.branch,
    rootDir: p.rootDir,
    serverId: p.serverId,
    customerId: p.customerId,
    app: p.app,
    productionDomain: p.productionDomain,
    previewDomain: p.previewDomain,
    containerPort: p.containerPort,
    autoDeploy: Boolean(p.autoDeploy),
    healthPath: p.healthPath,
    runtime: p.runtime,
    memoryMb: p.memoryMb,
    cpus: p.cpus,
    replicas: p.replicas,
    sleepAfterMinutes: p.sleepAfterMinutes,
    hasGitToken: Boolean(p.gitToken),
    env: env.map((v) => ({
      environment: v.environment,
      key: v.key,
      version: iso(v.updatedAt) ?? iso(v.createdAt),
    })),
    addons: links.map((l) => ({ addonId: l.addonId, prefix: l.prefix })),
    createdAt: iso(p.createdAt),
  }
}

const presentAddon = (a: Addon) => ({
  id: a.id,
  name: a.name,
  slug: a.slug,
  kind: a.kind,
  version: a.version,
  serverId: a.serverId,
  customerId: a.customerId,
  status: a.status,
  host: a.container,
  port: a.port,
  database: a.database,
  username: a.username,
  memoryMb: a.memoryMb,
  lastError: a.lastError,
  createdAt: iso(a.createdAt),
})

const presentDomain = (d: Domain) => ({
  id: d.id,
  hostname: d.hostname,
  serverId: d.serverId,
  projectId: d.projectId,
  upstream: d.upstream,
  status: d.status,
  lastError: d.lastError,
  appliedAt: iso(d.appliedAt),
})

/** Hosting customers and resellers never get API tokens; refuse them here too. */
function staffOnly(ctx: HttpContext) {
  const user = ctx.auth.use('api').getUserOrFail()
  if (user.isTenant) {
    ctx.response.forbidden({ error: 'Not available to hosting customers' })
    return false
  }
  return true
}

export default class ApiResourcesController {
  /** GET /api/v1/projects (projects:read) */
  async projects(ctx: HttpContext) {
    if (!staffOnly(ctx)) return
    const rows = await Project.query().orderBy('name').limit(500)
    const ids = rows.map((p) => p.id)
    const env = ids.length ? await EnvVar.query().whereIn('project_id', ids) : []
    const links = ids.length ? await AddonLink.query().whereIn('project_id', ids) : []
    return {
      data: rows.map((p) =>
        presentProject(
          p,
          env.filter((v) => v.projectId === p.id),
          links.filter((l) => l.projectId === p.id)
        )
      ),
    }
  }

  /** GET /api/v1/projects/:id (projects:read) */
  async project(ctx: HttpContext) {
    if (!staffOnly(ctx)) return
    const project = await Project.find(ctx.params.id)
    if (!project) return ctx.response.notFound({ error: 'Project not found' })
    const env = await EnvVar.query().where('project_id', project.id).orderBy('key')
    const links = await AddonLink.query().where('project_id', project.id)
    return { data: presentProject(project, env, links) }
  }

  /** GET /api/v1/addons (projects:read) */
  async addons(ctx: HttpContext) {
    if (!staffOnly(ctx)) return
    const rows = await Addon.query().orderBy('name').limit(500)
    return { data: rows.map(presentAddon) }
  }

  /** GET /api/v1/addons/:id (projects:read) */
  async addon(ctx: HttpContext) {
    if (!staffOnly(ctx)) return
    const addon = await Addon.find(ctx.params.id)
    if (!addon) return ctx.response.notFound({ error: 'Add-on not found' })
    return { data: presentAddon(addon) }
  }

  /** GET /api/v1/domains/:hostname (servers:read) */
  async domain(ctx: HttpContext) {
    if (!staffOnly(ctx)) return
    const hostname = String(ctx.params.hostname).toLowerCase()
    const domain = await Domain.findBy('hostname', hostname)
    if (!domain) return ctx.response.notFound({ error: 'Domain not found' })
    return { data: presentDomain(domain) }
  }
}
