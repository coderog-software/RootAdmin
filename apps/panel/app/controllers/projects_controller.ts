import type { ProjectRuntime } from '#services/builds'
import Addon from '#models/addon'
import AddonLink from '#models/addon_link'
import Build from '#models/build'
import { connectionEnv } from '#services/addons'
import Deployment from '#models/deployment'
import { replicasOf } from '#services/deploys'
import { meshServers, nodesOf, registryState } from '#services/fleet'
import EnvVar from '#models/env_var'
import { referencesIn } from '#services/vault'
import { buildToScan, scanOf } from '#services/vuln_scan'
import CronJob from '#models/cron_job'
import Process from '#models/process'
import { nextRun } from '#services/cron'
import Project from '#models/project'
import Domain from '#models/domain'
import { TRAFFIC_RANGES, summary } from '#services/traffic'
import Server from '#models/server'
import env from '#start/env'
import { actorFrom } from '#services/actor'
import { buildLog } from '#services/builds'
import { describe, operations } from '#app/operations/index'
import { denyRequest } from '#app/operations/policy'
import type { HttpContext } from '@adonisjs/core/http'

/** Bytes of log sent per poll, so a huge log never blocks the page. */
const LOG_CHUNK = 256 * 1024

function presentBuild(b: Build) {
  return {
    id: b.id,
    number: b.number,
    status: b.status,
    trigger: b.trigger,
    branch: b.branch,
    commitSha: b.commitSha,
    commitMessage: b.commitMessage,
    framework: b.framework,
    image: b.image,
    error: b.error,
    operationId: b.operationId,
    startedAt: b.startedAt?.toISO() ?? null,
    finishedAt: b.finishedAt?.toISO() ?? null,
    createdAt: b.createdAt.toISO()!,
  }
}

function presentProject(p: Project, serverName: string) {
  return {
    id: p.id,
    name: p.name,
    slug: p.slug,
    app: p.app,
    repoUrl: p.repoUrl,
    branch: p.branch,
    rootDir: p.rootDir,
    serverId: p.serverId,
    serverName,
    privateRepo: !!p.gitToken,
    productionDomain: p.productionDomain,
    previewDomain: p.previewDomain,
    containerPort: p.containerPort,
    autoDeploy: !!p.autoDeploy,
    healthPath: p.healthPath,
    runtime: p.runtime as ProjectRuntime,
    composeFile: p.composeFile,
    composeService: p.composeService,
    memoryMb: p.memoryMb,
    replicas: p.replicas,
    nodes: nodesOf(p),
    sleepAfterMinutes: p.sleepAfterMinutes,
    cpus: p.cpus === null ? null : Number(p.cpus),
    createdAt: p.createdAt.toISO()!,
  }
}

function presentDeployment(d: Deployment, buildNumber: number | null) {
  return {
    id: d.id,
    number: d.number,
    environment: d.environment,
    branch: d.branch,
    status: d.status,
    buildId: d.buildId,
    buildNumber,
    hostname: d.hostname,
    url: d.hostname ? `https://${d.hostname}` : null,
    port: d.port,
    replicas: replicasOf(d).length,
    sleeping: !!d.sleepingAt,
    error: d.error,
    operationId: d.operationId,
    createdAt: d.createdAt.toISO()!,
  }
}

function catalogFor(ctx: HttpContext, names: string[]) {
  const actor = actorFrom(ctx)
  return operations
    .all()
    .filter((d) => names.includes(d.name) && denyRequest(d, actor) === null)
    .map(describe)
}

/** Projects and builds (M7). Changes go through project.* operations. */
export default class ProjectsController {
  async index(ctx: HttpContext) {
    const projects = await Project.query().orderBy('name')
    const servers = await Server.query().orderBy('name')
    const names = new Map(servers.map((s) => [s.id, s.name]))
    const latest = new Map<string, ReturnType<typeof presentBuild>>()
    for (const p of projects) {
      const b = await Build.query().where('project_id', p.id).orderBy('number', 'desc').first()
      if (b) latest.set(p.id, presentBuild(b))
    }
    return ctx.inertia.render('projects/index', {
      projects: projects.map((p) => ({
        ...presentProject(p, names.get(p.serverId) ?? 'Unknown'),
        latestBuild: latest.get(p.id) ?? null,
      })),
      servers: servers
        .filter((s) => s.status === 'online' || s.status === 'offline')
        .map((s) => ({ id: s.id, name: s.name })),
      catalog: catalogFor(ctx, ['project.create']),
    })
  }

  /** GET /projects/:id/traffic: requests and privacy-first analytics (M11). */
  async traffic({ inertia, params, request }: HttpContext) {
    const project = await Project.findOrFail(params.id)
    const hours = Number(request.qs().hours)
    const range = (TRAFFIC_RANGES as readonly number[]).includes(hours) ? hours : 24
    const domains = await Domain.query().where('project_id', project.id).orderBy('hostname')
    return inertia.render('projects/traffic', {
      project: { id: project.id, name: project.name },
      hosts: domains.map((d) => d.hostname),
      range,
      traffic: await summary(project.id, range),
    })
  }

  async show(ctx: HttpContext) {
    const project = await Project.findOrFail(ctx.params.id)
    const server = await Server.find(project.serverId)
    const builds = await Build.query()
      .where('project_id', project.id)
      .orderBy('number', 'desc')
      .limit(30)
    const deployments = await Deployment.query()
      .where('project_id', project.id)
      .orderBy('number', 'desc')
      .limit(30)
    const numbers = new Map(builds.map((b) => [b.id, b.number]))
    const envVars = await EnvVar.query()
      .where('project_id', project.id)
      .orderBy('environment')
      .orderBy('key')
    const catalog = catalogFor(ctx, [
      'project.build',
      'project.delete',
      'project.deploy',
      'project.undeploy',
      'project.configure',
      'project.scale',
      'project.servers.set',
      'project.sleep.set',
      'project.sleep',
      'project.wake',
      'project.env.set',
      'project.scan',
      'project.env.unset',
      'project.process.set',
      'project.process.remove',
      'project.cron.set',
      'project.cron.remove',
      'project.cron.run',
    ])
    const processes = await Process.query().where('project_id', project.id).orderBy('name')
    const cronJobs = await CronJob.query().where('project_id', project.id).orderBy('name')
    const next = (schedule: string) => {
      try {
        return nextRun(schedule)?.toISOString() ?? null
      } catch {
        return null
      }
    }
    const links = await AddonLink.query().where('project_id', project.id).orderBy('id')
    const linked = await Addon.query().whereIn(
      'id',
      links.map((l) => l.addonId)
    )
    // Only people who may change the project see the webhook secret.
    const canWrite = catalog.length > 0
    const watched = await buildToScan(project.id)
    const scan = watched ? scanOf(watched) : null
    // Other mesh servers copies can run on (M16), once the registry is ready.
    const mesh = await meshServers()
    const registry = await registryState()
    return ctx.inertia.render('projects/show', {
      fleet: {
        ready: !!registry?.host && mesh.some((s) => s.id === project.serverId),
        servers: mesh
          .filter((s) => s.id !== project.serverId)
          .map((s) => ({ id: s.id, name: s.name, meshIp: s.meshIp })),
        hasAddons: links.length > 0,
      },
      // Known vulnerabilities in the build live in production (M15).
      vulnerabilities: watched
        ? {
            buildId: watched.id,
            buildNumber: watched.number,
            hasInventory: !!watched.inventory,
            scannedAt: scan?.scannedAt ?? null,
            counts: scan?.counts ?? null,
          }
        : null,
      project: presentProject(project, server?.name ?? 'Unknown'),
      builds: builds.map(presentBuild),
      deployments: deployments.map((d) => presentDeployment(d, numbers.get(d.buildId) ?? null)),
      // Names only: values are secrets and never sent to the browser.
      envVars: envVars.map((v) => ({
        environment: v.environment,
        key: v.key,
        // Secret names it refers to (names, never values).
        secrets: referencesIn(v.revealValue()),
      })),
      processes: processes.map((p) => ({ id: p.id, name: p.name, command: p.argv.join(' ') })),
      cronJobs: cronJobs.map((c) => ({
        id: c.id,
        name: c.name,
        schedule: c.schedule,
        command: c.argv.join(' '),
        enabled: !!c.enabled,
        timeoutSeconds: c.timeoutSeconds,
        lastRunAt: c.lastRunAt?.toISO() ?? null,
        lastStatus: c.lastStatus,
        lastOperationId: c.lastOperationId,
        nextRunAt: c.enabled ? next(c.schedule) : null,
      })),
      addons: links.flatMap((l) => {
        const a = linked.find((x) => x.id === l.addonId)
        return a
          ? [
              {
                id: a.id,
                name: a.name,
                kind: a.kind,
                status: a.status,
                variables: Object.keys(connectionEnv(a, l.prefix)),
              },
            ]
          : []
      }),
      webhook: {
        url: `${env.get('APP_URL').replace(/\/$/, '')}/hooks/git/${project.id}`,
        secret: canWrite ? project.revealWebhookSecret() : null,
      },
      catalog,
    })
  }

  /** Every deployment across projects, newest first. */
  async deployments({ inertia }: HttpContext) {
    const rows = await Deployment.query().orderBy('created_at', 'desc').limit(100)
    const projects = await Project.query().whereIn('id', [...new Set(rows.map((d) => d.projectId))])
    const names = new Map(projects.map((p) => [p.id, p.name]))
    const builds = await Build.query().whereIn(
      'id',
      rows.map((d) => d.buildId)
    )
    const numbers = new Map(builds.map((b) => [b.id, b.number]))
    return inertia.render('projects/deployments', {
      deployments: rows.map((d) => ({
        ...presentDeployment(d, numbers.get(d.buildId) ?? null),
        projectId: d.projectId,
        projectName: names.get(d.projectId) ?? 'Deleted project',
      })),
    })
  }

  async build(ctx: HttpContext) {
    const build = await Build.findOrFail(ctx.params.id)
    const project = await Project.findOrFail(build.projectId)
    const server = await Server.find(project.serverId)
    return ctx.inertia.render('projects/build', {
      project: presentProject(project, server?.name ?? 'Unknown'),
      build: presentBuild(build),
    })
  }

  /** GET /builds/:id/log?offset=n: new log output since `offset`, for live tailing. */
  async buildLog({ params, request }: HttpContext) {
    const build = await Build.findOrFail(params.id)
    const log = await buildLog(build)
    const from = Math.max(0, Math.min(Number(request.input('offset', 0)) || 0, log.length))
    const text = log.slice(from, from + LOG_CHUNK)
    return {
      status: build.status,
      text,
      offset: from + text.length,
      done: build.status !== 'running' && from + text.length >= log.length,
    }
  }
}
