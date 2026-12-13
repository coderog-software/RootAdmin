import { DateTime } from 'luxon'
import db from '@adonisjs/lucid/services/db'
import logger from '@adonisjs/core/services/logger'
import type Build from '#models/build'
import Deployment from '#models/deployment'
import Domain from '#models/domain'
import EnvVar from '#models/env_var'
import Secret from '#models/secret'
import { fillReferences, referencesIn } from '#services/vault'
import Process from '#models/process'
import type Project from '#models/project'
import { linkedEnv } from '#services/addons'
import { emit } from '#services/alerts'
import { applyEdge } from '#services/edge'
import { runOnServer } from '#services/server_jobs'

/**
 * Deployments (M8). A deployment runs one build's image as a container on
 * the project's server, published on a loopback port. Caddy routes the
 * environment's hostname to it. New containers start and pass a health
 * check before traffic moves, then the previous one is removed
 * (blue/green, so a deploy has no downtime and a bad one never goes live).
 */

export const ENVIRONMENTS = ['production', 'preview'] as const
export type Environment = (typeof ENVIRONMENTS)[number]

export const ENV_KEY = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/
export const MIN_PORT = 20000
export const MAX_PORT = 29999
/** Private docker network shared with add-ons (M10). */
export const NETWORK = 'rootadmin'
export const DEPLOY_TIMEOUT_MS = 11 * 60_000

export function branchSlug(branch: string) {
  return (
    branch
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40)
      .replace(/-+$/, '') || 'branch'
  )
}

/** Where a deployment is served, or null when no domain is set for it. */
export function hostnameFor(project: Project, environment: Environment, branch: string) {
  if (environment === 'production') return project.productionDomain
  return project.previewDomain ? `${branchSlug(branch)}.${project.previewDomain}` : null
}

export function containerPortFor(project: Project, build: Build) {
  if (project.containerPort) return project.containerPort
  const fw = build.framework ?? ''
  return fw.startsWith('static') || fw === 'php' || fw === 'laravel' ? 8080 : 3000
}

/** Resource limits sent to the agent for every container of a project (M9). */
export function limitsFor(project: Project) {
  return { memoryMb: project.memoryMb ?? 0, cpus: Number(project.cpus ?? 0) }
}

/** Names of all containers of a deployment: the web container and its workers. */
export function containersOf(d: Deployment): string[] {
  return [d.container, ...(d.workers ? (JSON.parse(d.workers) as string[]) : [])]
}

/** Lowest host port on the server not used by a live deployment. */
async function allocatePort(serverId: string) {
  const rows = await db
    .from('deployments')
    .where('server_id', serverId)
    .whereIn('status', ['deploying', 'active'])
    .select('port')
  const used = new Set(rows.map((r) => Number(r.port)))
  for (let p = MIN_PORT; p <= MAX_PORT; p++) if (!used.has(p)) return p
  throw new Error('No free ports left on this server for new deployments')
}

export async function envFor(project: Project, environment: Environment, containerPort: number) {
  const vars = await EnvVar.query()
    .where('project_id', project.id)
    .where('environment', environment)
  // Add-on connection variables first, so a project's own variable can override one.
  const env: Record<string, string> = { ...(await linkedEnv(project.id)) }
  if (containerPort) env.PORT = String(containerPort)
  const raw = vars.map((v) => [v.key, v.revealValue()] as const)
  // ${secret:NAME} references are filled from the vault (M15) just before the
  // deploy, so the value lives in one place and a rotation reaches every project.
  const names = [...new Set(raw.flatMap(([, value]) => referencesIn(value)))]
  const secrets = await Secret.valuesFor(project.id, names)
  for (const [key, value] of raw) env[key] = fillReferences(value, secrets)
  return env
}

async function removeContainer(serverId: string, name: string, operationId: string) {
  try {
    await runOnServer(serverId, 'container.remove', { name }, operationId, 120_000)
    return true
  } catch (error) {
    logger.warn({ err: error, name }, 'could not remove container')
    return false
  }
}

/** Point a hostname at a deployment and push the routes to Caddy. */
async function route(project: Project, hostname: string, port: number, operationId: string) {
  const existing = await Domain.findBy('hostname', hostname)
  if (existing && existing.projectId !== project.id) {
    throw new Error(`${hostname} is already attached elsewhere; detach it first`)
  }
  const domain = existing ?? new Domain()
  const previous = existing?.upstream ?? null
  domain.merge({
    hostname,
    serverId: project.serverId,
    upstream: `127.0.0.1:${port}`,
    projectId: project.id,
    status: 'pending',
  })
  await domain.save()
  try {
    await applyEdge(project.serverId, operationId)
  } catch (error) {
    if (previous) {
      domain.upstream = previous
      await domain.save()
    } else {
      await domain.delete()
    }
    throw error
  }
}

/** Run a build on its project's server and send the environment's traffic to it. */
export async function deploy(
  project: Project,
  build: Build,
  opts: { environment: Environment; operationId: string; actorId: number | null }
) {
  if (build.projectId !== project.id) throw new Error('That build belongs to another project')
  if (build.status !== 'succeeded' || !build.image) {
    throw new Error(`Build #${build.number} did not succeed, so it cannot be deployed`)
  }
  const { environment, operationId } = opts
  const branch = environment === 'production' ? project.branch : build.branch
  const hostname = hostnameFor(project, environment, branch)
  if (hostname) {
    const owner = await Domain.findBy('hostname', hostname)
    if (owner && owner.projectId !== project.id) {
      throw new Error(`${hostname} is already attached elsewhere; detach it first`)
    }
  }

  const last = await db
    .from('deployments')
    .where('project_id', project.id)
    .max('number as n')
    .first()
  const number = Number(last?.n ?? 0) + 1
  const containerPort = containerPortFor(project, build)
  const tag = environment === 'production' ? 'prod' : `pv-${branchSlug(branch).slice(0, 20)}`
  const deployment = await Deployment.create({
    projectId: project.id,
    buildId: build.id,
    serverId: project.serverId,
    number,
    environment,
    branch,
    status: 'deploying',
    container: `ra-${project.slug}-${tag}-${number}`.replace(/-+/g, '-'),
    port: await allocatePort(project.serverId),
    hostname,
    operationId,
    createdById: opts.actorId,
    startedAt: DateTime.now(),
  })

  const fail = async (error: unknown) => {
    deployment.merge({
      status: 'failed',
      error: String((error as Error).message).slice(0, 1000),
      finishedAt: DateTime.now(),
    })
    await deployment.save()
    await emit(
      'deploy.failed',
      `project:${project.id}`,
      project.serverId,
      `Deploy #${number} of ${project.name} (${environment}) failed: ${deployment.error}`
    )
    return error
  }

  const env = await envFor(project, environment, containerPort)
  const labels = {
    'rootadmin.project': project.id,
    'rootadmin.deployment': deployment.id,
    'rootadmin.environment': environment,
  }
  try {
    await runOnServer(
      project.serverId,
      'container.run',
      {
        name: deployment.container,
        image: build.image,
        port: deployment.port,
        containerPort,
        env,
        labels,
        healthPath: project.healthPath ?? '',
        limits: limitsFor(project),
        network: NETWORK,
      },
      operationId,
      DEPLOY_TIMEOUT_MS
    )
  } catch (error) {
    throw await fail(error)
  }

  // Workers (production only) start before traffic moves, so a broken
  // worker fails the deploy and the live version keeps running.
  const workers: string[] = []
  if (environment === 'production') {
    const processes = await Process.query().where('project_id', project.id).orderBy('name')
    for (const proc of processes) {
      const name = `${deployment.container}-w-${proc.name}`
      try {
        await runOnServer(
          project.serverId,
          'container.run',
          {
            name,
            image: build.image,
            port: 0,
            containerPort: 0,
            worker: true,
            command: proc.argv,
            env,
            labels: { ...labels, 'rootadmin.process': proc.name },
            limits: limitsFor(project),
            network: NETWORK,
          },
          operationId,
          DEPLOY_TIMEOUT_MS
        )
        workers.push(name)
      } catch (error) {
        for (const n of [deployment.container, ...workers]) {
          await removeContainer(project.serverId, n, operationId)
        }
        throw await fail(new Error(`Worker "${proc.name}": ${(error as Error).message}`))
      }
    }
    deployment.workers = JSON.stringify(workers)
    await deployment.save()
  }

  if (hostname) {
    try {
      await route(project, hostname, deployment.port, operationId)
    } catch (error) {
      for (const n of containersOf(deployment)) {
        await removeContainer(project.serverId, n, operationId)
      }
      throw await fail(error)
    }
  }

  // Traffic has moved: retire the previous deployment of this environment.
  const previous = await Deployment.query()
    .where('project_id', project.id)
    .where('environment', environment)
    .where('branch', branch)
    .where('status', 'active')
    .whereNot('id', deployment.id)
  for (const old of previous) {
    for (const n of containersOf(old)) await removeContainer(old.serverId, n, operationId)
    old.merge({ status: 'superseded', finishedAt: DateTime.now() })
    await old.save()
  }
  deployment.merge({ status: 'active', finishedAt: DateTime.now() })
  await deployment.save()
  return deployment
}

/** Stop an environment: remove its containers and its route. */
export async function undeploy(
  project: Project,
  environment: Environment,
  branch: string,
  operationId: string
) {
  const live = await Deployment.query()
    .where('project_id', project.id)
    .where('environment', environment)
    .where('branch', branch)
    .whereIn('status', ['active', 'deploying'])
  const hosts = new Set(live.map((d) => d.hostname).filter((h): h is string => !!h))
  if (hosts.size) {
    await Domain.query()
      .whereIn('hostname', [...hosts])
      .where('project_id', project.id)
      .delete()
    await applyEdge(project.serverId, operationId)
  }
  for (const d of live) {
    for (const n of containersOf(d)) await removeContainer(d.serverId, n, operationId)
    d.merge({ status: 'stopped', finishedAt: DateTime.now() })
    await d.save()
  }
  return { stopped: live.length }
}
