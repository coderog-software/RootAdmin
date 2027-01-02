import { DateTime } from 'luxon'
import db from '@adonisjs/lucid/services/db'
import logger from '@adonisjs/core/services/logger'
import Build from '#models/build'
import Deployment from '#models/deployment'
import Domain from '#models/domain'
import EnvVar from '#models/env_var'
import Secret from '#models/secret'
import { fillReferences, referencesIn } from '#services/vault'
import Process from '#models/process'
import Project from '#models/project'
import Server from '#models/server'
import { linkedEnv } from '#services/addons'
import { emit } from '#services/alerts'
import { wantRecords } from '#services/dns'
import { applyEdge } from '#services/edge'
import { runOnServer } from '#services/server_jobs'
import { meshIps, remoteImage as registryImage, serversOf, shipImage } from '#services/fleet'
import { assertActive, assertRoom, previewDelta, tenantArg } from '#services/customer_limits'
import { appSpecOf } from '#app/catalogue/templates'
import { oneCopy, oneCopyKind } from '#services/builds'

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

/** Most copies of a web container one project may run (M16). */
export const MAX_REPLICAS = 10

export interface Replica {
  name: string
  port: number
  /** Set when the copy runs on another server of the mesh (M16 part 2). */
  serverId?: string
  /** That server's mesh address: the copy listens there and the edge dials it. */
  addr?: string
}

/** The web containers of a deployment: the first copy, then the others (M16). */
export function replicasOf(d: Deployment): Replica[] {
  const more = d.replicas ? (JSON.parse(d.replicas) as Replica[]) : []
  return [{ name: d.container, port: d.port }, ...more]
}

/** Names of all containers of a deployment: its web copies and its workers. */
export function containersOf(d: Deployment): string[] {
  return [
    ...replicasOf(d).map((r) => r.name),
    ...(d.workers ? (JSON.parse(d.workers) as string[]) : []),
  ]
}

/** Every container of a deployment with the server it runs on. */
export function placedOf(d: Deployment): { serverId: string; name: string }[] {
  return [
    ...replicasOf(d).map((r) => ({ serverId: r.serverId ?? d.serverId, name: r.name })),
    ...(d.workers ? (JSON.parse(d.workers) as string[]) : []).map((name) => ({
      serverId: d.serverId,
      name,
    })),
  ]
}

/** The dial addresses Caddy balances over, space separated in domains.upstream. */
export const upstreamOf = (replicas: Replica[]) =>
  replicas.map((r) => `${r.addr ?? '127.0.0.1'}:${r.port}`).join(' ')

/** Lowest free host ports on a server, not used by any live deployment's copies there. */
async function allocatePorts(serverId: string, count: number, also: number[] = []) {
  const rows = await Deployment.query().whereIn('status', ['deploying', 'active'])
  const used = new Set([
    ...also,
    ...rows.flatMap((d) =>
      replicasOf(d)
        .filter((r) => (r.serverId ?? d.serverId) === serverId)
        .map((r) => r.port)
    ),
  ])
  const out: number[] = []
  for (let p = MIN_PORT; p <= MAX_PORT && out.length < count; p++) if (!used.has(p)) out.push(p)
  if (out.length < count) throw new Error('No free ports left on this server for new deployments')
  return out
}

/** How many web copies an environment runs. Previews always run one. */
export const replicaCount = (project: Project, environment: Environment) =>
  environment === 'production' ? Math.min(Math.max(project.replicas ?? 1, 1), MAX_REPLICAS) : 1

const LINK_REF =
  /\$\{link:([A-Za-z_][A-Za-z0-9_]{0,127})(?::(host|port|hostport|user|password|database))?\}/g
const PROJECT_URL = /\$\{project:url\}/g

type LinkPart = 'host' | 'port' | 'hostport' | 'user' | 'password' | 'database'

/** One part of a connection URL, for apps that want host, user and so on apart (M18). */
function partOf(name: string, value: string, part: LinkPart) {
  let u: URL
  try {
    u = new URL(value)
  } catch {
    throw new Error(`${name} is not a URL, so it has no ${part}`)
  }
  switch (part) {
    case 'host':
      return u.hostname
    case 'port':
      return u.port
    case 'hostport':
      return u.host
    case 'user':
      return decodeURIComponent(u.username)
    case 'password':
      return decodeURIComponent(u.password)
    case 'database':
      return decodeURIComponent(u.pathname.replace(/^\//, ''))
  }
}

/**
 * Replace each ${link:NAME} (or ${link:NAME:part}) with a linked add-on's
 * variable, and ${project:url} with where the deployment is served. Unknown
 * names fail the deploy.
 */
export function fillLinks(value: string, linked: Record<string, string>, projectUrl = ''): string {
  return value
    .replace(LINK_REF, (_m, name: string, part?: LinkPart) => {
      const v = linked[name]
      if (v === undefined) throw new Error(`No linked add-on provides ${name}`)
      return part ? partOf(name, v, part) : v
    })
    .replace(PROJECT_URL, () => projectUrl)
}

/** The public address of a deployment: its hostname, or its loopback port. */
export function urlFor(hostname: string | null, port: number) {
  return hostname ? `https://${hostname}` : `http://127.0.0.1:${port}`
}

export async function envFor(
  project: Project,
  environment: Environment,
  containerPort: number,
  projectUrl = ''
) {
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
  // ${link:NAME} (M18) copies a linked add-on's variable under another name,
  // e.g. Laravel's DB_URL from DATABASE_URL, so it follows the add-on.
  const linked = { ...env }
  for (const [key, value] of raw) {
    env[key] = fillLinks(fillReferences(value, secrets), linked, projectUrl)
  }
  return env
}

/** The named volume a catalogue app keeps its data in (M18 part 2). */
export function appVolumes(project: Project) {
  const app = project.app ? appSpecOf(project.app) : null
  if (!app) return []
  return [{ name: `ra-vol-${project.slug}-data`.slice(0, 70), path: app.volumePath }]
}

/**
 * Apps and compose stacks run one copy on their own server: their data
 * volumes are not shared.
 */
export function assertNotApp(project: Project, what: string) {
  if (oneCopy(project))
    throw new Error(`${project.name} runs ${oneCopyKind(project)}, which ${what}`)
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

/** Point a hostname at a deployment's copies and push the routes to Caddy. */
async function route(project: Project, hostname: string, upstream: string, operationId: string) {
  const existing = await Domain.findBy('hostname', hostname)
  if (existing && existing.projectId !== project.id) {
    throw new Error(`${hostname} is already attached elsewhere; detach it first`)
  }
  const domain = existing ?? new Domain()
  const previous = existing?.upstream ?? null
  domain.merge({
    hostname,
    serverId: project.serverId,
    upstream,
    projectId: project.id,
    status: 'pending',
  })
  await domain.save()
  // A new name of ours. A customer's name is never written into our zones.
  if (!existing && !project.customerId) {
    const preview = hostname !== project.productionDomain && project.previewDomain
    await wantRecords(preview ? `*.${preview}` : hostname)
  }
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

/** Start one web copy of a build; the agent waits for its health check. */
async function runWeb(
  project: Project,
  build: Build,
  replica: Replica,
  opts: {
    env: Record<string, string>
    labels: Record<string, string>
    containerPort: number
    operationId: string
    /** The registry image, for copies on other servers. */
    remoteImage?: string
  }
) {
  const remote = !!replica.serverId && replica.serverId !== project.serverId
  if (remote && !opts.remoteImage) throw new Error('No registry image for a copy on another server')
  // A catalogue app is named, never its image: the agent's allow-list picks it.
  const source = project.app
    ? { app: project.app, image: '', volumes: appVolumes(project), healthSeconds: 300 }
    : { image: remote ? opts.remoteImage : build.image }
  return runOnServer(
    replica.serverId ?? project.serverId,
    'container.run',
    {
      name: replica.name,
      ...source,
      port: replica.port,
      ...(remote ? { bindIp: replica.addr } : {}),
      containerPort: opts.containerPort,
      env: opts.env,
      labels: opts.labels,
      healthPath: project.healthPath ?? '',
      limits: limitsFor(project),
      network: NETWORK,
      ...(await tenantArg(project.customerId)),
    },
    opts.operationId,
    DEPLOY_TIMEOUT_MS
  )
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
  if (oneCopy(project) && environment !== 'production') {
    assertNotApp(project, 'runs in production only')
  }
  const branch = environment === 'production' ? project.branch : build.branch
  const hostname = hostnameFor(project, environment, branch)
  await assertActive(project)
  if (environment === 'preview' && project.customerId) {
    // A new branch preview counts against the customer's package (M17).
    const live = await Deployment.query()
      .where('project_id', project.id)
      .where('environment', 'preview')
      .where('branch', branch)
      .where('status', 'active')
      .first()
    if (!live) await assertRoom(project.customerId, await previewDelta(project))
  }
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
  const count = oneCopy(project) ? 1 : replicaCount(project, environment)
  const container = `ra-${project.slug}-${tag}-${number}`.replace(/-+/g, '-')
  // Production copies go round-robin over the project's servers (M16), the primary first.
  const servers =
    environment === 'production' && !oneCopy(project) ? serversOf(project) : [project.serverId]
  const addrs = await meshIps(servers.slice(1))
  const portsBy = new Map<string, number[]>()
  for (const id of servers) {
    const n =
      Math.floor(count / servers.length) + (servers.indexOf(id) < count % servers.length ? 1 : 0)
    if (id !== project.serverId && n && !addrs.has(id)) {
      throw new Error('A server of this project has left the mesh; change its servers first')
    }
    portsBy.set(id, n ? await allocatePorts(id, n) : [])
  }
  const plan: Replica[] = []
  for (let i = 0; i < count; i++) {
    const id = servers[i % servers.length]
    const port = portsBy.get(id)!.shift()!
    const name = i === 0 ? container : `${container}-r${i + 1}`
    plan.push(
      id === project.serverId ? { name, port } : { name, port, serverId: id, addr: addrs.get(id) }
    )
  }
  const deployment = await Deployment.create({
    projectId: project.id,
    buildId: build.id,
    serverId: project.serverId,
    number,
    environment,
    branch,
    status: 'deploying',
    container,
    port: plan[0].port,
    replicas: count > 1 ? JSON.stringify(plan.slice(1)) : null,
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

  const url = urlFor(hostname, plan[0].port)
  let env: Record<string, string>
  try {
    env = await envFor(project, environment, containerPort, url)
  } catch (error) {
    throw await fail(error)
  }
  const labels = {
    'rootadmin.project': project.id,
    'rootadmin.deployment': deployment.id,
    'rootadmin.environment': environment,
  }
  // Copies on other servers run the image from the private registry.
  const others = [...new Set(plan.flatMap((r) => (r.serverId ? [r.serverId] : [])))]
  let remoteImage: string | undefined
  if (others.length) {
    try {
      remoteImage = await shipImage(build, project.serverId, others, operationId)
    } catch (error) {
      throw await fail(new Error(`Sending the image to other servers: ${(error as Error).message}`))
    }
  }

  // A catalogue app's or compose stack's volumes are not safe to share
  // between two copies, so the old copy stops first (a short outage
  // instead of blue/green).
  const stopped: Deployment[] = []
  if (oneCopy(project)) {
    const running = await Deployment.query()
      .where('project_id', project.id)
      .where('environment', environment)
      .where('status', 'active')
      .whereNot('id', deployment.id)
    for (const old of running) {
      for (const c of placedOf(old)) await removeContainer(c.serverId, c.name, operationId)
      stopped.push(old)
    }
  }

  // Every copy must start and pass its health check before traffic moves.
  const started: Replica[] = []
  for (const r of replicasOf(deployment)) {
    try {
      await runWeb(project, build, r, { env, labels, containerPort, operationId, remoteImage })
      started.push(r)
    } catch (error) {
      for (const s of started) {
        await removeContainer(s.serverId ?? project.serverId, s.name, operationId)
      }
      for (const old of stopped) await restoreApp(old, operationId)
      throw await fail(count > 1 ? new Error(`Copy ${r.name}: ${(error as Error).message}`) : error)
    }
  }

  // Workers (production only) start before traffic moves, so a broken
  // worker fails the deploy and the live version keeps running.
  if (environment === 'production' && !oneCopy(project)) {
    try {
      deployment.workers = JSON.stringify(
        await startWorkers(project, build, deployment, env, labels, operationId)
      )
    } catch (error) {
      for (const s of started) {
        await removeContainer(s.serverId ?? project.serverId, s.name, operationId)
      }
      throw await fail(error as Error)
    }
    await deployment.save()
  }

  if (hostname) {
    try {
      await route(project, hostname, upstreamOf(replicasOf(deployment)), operationId)
    } catch (error) {
      for (const c of placedOf(deployment)) await removeContainer(c.serverId, c.name, operationId)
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
    for (const c of placedOf(old)) await removeContainer(c.serverId, c.name, operationId)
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
    for (const c of placedOf(d)) await removeContainer(c.serverId, c.name, operationId)
    d.merge({ status: 'stopped', finishedAt: DateTime.now() })
    await d.save()
  }
  return { stopped: live.length }
}

/**
 * Stop everything of a project that is about to be deleted: every live
 * copy and worker on every server, and its routes. With deleteData, its
 * named volumes (compose stacks, catalogue apps) go too.
 */
export async function teardown(project: Project, operationId: string, deleteData: boolean) {
  const live = await Deployment.query()
    .where('project_id', project.id)
    .whereIn('status', ['active', 'deploying'])
  const routed = await Domain.query().where('project_id', project.id)
  if (routed.length) {
    await Domain.query().where('project_id', project.id).delete()
    await applyEdge(project.serverId, operationId).catch((error) => {
      logger.warn({ err: error, project: project.id }, 'could not update the edge')
    })
  }
  // A disabled server is gone for good: nothing there to stop.
  const gone = await Server.query().whereNotNull('disabled_at').select('id')
  const disabled = new Set(gone.map((s) => s.id))
  let failed = 0
  for (const d of live) {
    for (const c of placedOf(d)) {
      if (disabled.has(c.serverId)) continue
      if (!(await removeContainer(c.serverId, c.name, operationId))) failed++
    }
    d.merge({ status: 'stopped', finishedAt: DateTime.now() })
    await d.save()
  }
  if (failed) throw new Error(`${failed} container(s) could not be stopped; try again`)
  let volumes: string[] = []
  if (deleteData && !disabled.has(project.serverId)) {
    const out = (await runOnServer(
      project.serverId,
      'project.volumes.remove',
      { project: project.slug },
      operationId,
      150_000
    )) as { removed?: string[] } | null
    volumes = out?.removed ?? []
  }
  return { stopped: live.length, volumes }
}

/**
 * Change how many web copies production runs, without a redeploy (M16).
 * New copies start and pass their health check before they get traffic;
 * removed copies stop getting traffic before they are stopped.
 */
export async function scaleProduction(project: Project, replicas: number, operationId: string) {
  if (replicas > 1) assertNotApp(project, 'runs one copy')
  if (replicas < 1 || replicas > MAX_REPLICAS) {
    throw new Error(`Replicas must be between 1 and ${MAX_REPLICAS}`)
  }
  const before = project.replicas
  project.replicas = replicas
  await project.save()
  const live = await Deployment.query()
    .where('project_id', project.id)
    .where('environment', 'production')
    .where('status', 'active')
    .orderBy('number', 'desc')
    .first()
  if (!live) return { replicas, before, live: false, started: 0, stopped: 0 }
  // A sleeping deployment wakes with the new count (M16).
  if (live.sleepingAt)
    return { replicas, before, live: false, sleeping: true, started: 0, stopped: 0 }

  const current = replicasOf(live)
  const save = async (list: Replica[]) => {
    live.replicas = list.length > 1 ? JSON.stringify(list.slice(1)) : null
    await live.save()
    if (live.hostname) await route(project, live.hostname, upstreamOf(list), operationId)
  }

  if (replicas > current.length) {
    const build = await Build.findOrFail(live.buildId)
    const containerPort = containerPortFor(project, build)
    const env = await envFor(project, 'production', containerPort)
    const labels = {
      'rootadmin.project': project.id,
      'rootadmin.deployment': live.id,
      'rootadmin.environment': 'production',
    }
    // Each new copy goes to the project's server with the fewest copies (M16).
    const servers = serversOf(project)
    const addrs = await meshIps(servers.slice(1))
    const load = new Map(servers.map((id) => [id, 0]))
    for (const r of current) {
      const id = r.serverId ?? project.serverId
      if (load.has(id)) load.set(id, load.get(id)! + 1)
    }
    const targets: string[] = []
    for (let i = current.length; i < replicas; i++) {
      const id = [...load.entries()]
        .filter(([sid]) => sid === project.serverId || addrs.has(sid))
        .sort((a, b) => a[1] - b[1])[0][0]
      load.set(id, load.get(id)! + 1)
      targets.push(id)
    }
    const others = [...new Set(targets.filter((id) => id !== project.serverId))]
    let remoteImage: string | undefined
    try {
      if (others.length) {
        remoteImage = await shipImage(build, project.serverId, others, operationId)
      }
    } catch (error) {
      project.replicas = before
      await project.save()
      throw new Error(`Sending the image to other servers: ${(error as Error).message}`)
    }
    const portsBy = new Map<string, number[]>()
    for (const id of new Set(targets)) {
      portsBy.set(id, await allocatePorts(id, targets.filter((t) => t === id).length))
    }
    const taken = new Set(current.map((r) => r.name))
    const added: Replica[] = []
    let n = 2
    for (const id of targets) {
      const port = portsBy.get(id)!.shift()!
      while (taken.has(`${live.container}-r${n}`)) n++
      const name = `${live.container}-r${n}`
      const r: Replica =
        id === project.serverId ? { name, port } : { name, port, serverId: id, addr: addrs.get(id) }
      taken.add(r.name)
      try {
        await runWeb(project, build, r, { env, labels, containerPort, operationId, remoteImage })
      } catch (error) {
        for (const a of added) {
          await removeContainer(a.serverId ?? project.serverId, a.name, operationId)
        }
        project.replicas = current.length
        await project.save()
        throw new Error(`Copy ${r.name} did not start: ${(error as Error).message}`)
      }
      added.push(r)
    }
    await save([...current, ...added])
    return { replicas, before, live: true, started: added.length, stopped: 0 }
  }

  if (replicas < current.length) {
    // Remove from the server with the most copies, newest first; the first copy stays.
    const keep = [...current]
    const drop: Replica[] = []
    while (keep.length > replicas) {
      const count = new Map<string, number>()
      for (const r of keep) {
        const id = r.serverId ?? project.serverId
        count.set(id, (count.get(id) ?? 0) + 1)
      }
      const droppable = new Set(keep.slice(1).map((r) => r.serverId ?? project.serverId))
      const busiest = [...count.entries()]
        .filter(([id]) => droppable.has(id))
        .sort((x, y) => y[1] - x[1])[0][0]
      const at = keep.findLastIndex((r, i) => i > 0 && (r.serverId ?? project.serverId) === busiest)
      drop.push(...keep.splice(at, 1))
    }
    await save(keep) // traffic first, then the containers
    for (const r of drop) await removeContainer(r.serverId ?? project.serverId, r.name, operationId)
    return { replicas, before, live: true, started: 0, stopped: drop.length }
  }
  return { replicas, before, live: true, started: 0, stopped: 0 }
}

/**
 * Start a production deployment's worker processes. On failure the workers
 * started so far are removed and the error names the worker.
 */
async function startWorkers(
  project: Project,
  build: Build,
  deployment: Deployment,
  env: Record<string, string>,
  labels: Record<string, string>,
  operationId: string
) {
  const workers: string[] = []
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
          ...(await tenantArg(project.customerId)),
        },
        operationId,
        DEPLOY_TIMEOUT_MS
      )
      workers.push(name)
    } catch (error) {
      for (const n of workers) await removeContainer(project.serverId, n, operationId)
      throw new Error(`Worker "${proc.name}": ${(error as Error).message}`)
    }
  }
  return workers
}

/**
 * Scale to zero (M16 part 3). A sleeping deployment keeps its record, ports
 * and route; its containers are removed and the edge sends its hostname to
 * the agent's wake page. The first request there wakes it again.
 */
export async function sleepDeployment(d: Deployment, operationId: string) {
  if (d.status !== 'active' || d.sleepingAt) return { slept: false }
  const project = await Project.findOrFail(d.projectId)
  d.sleepingAt = DateTime.now()
  d.wakeRequestedAt = null
  await d.save()
  try {
    if (d.hostname) await applyEdge(project.serverId, operationId) // traffic first
  } catch (error) {
    d.sleepingAt = null
    await d.save()
    throw error
  }
  for (const c of placedOf(d)) await removeContainer(c.serverId, c.name, operationId)
  return { slept: true, deployment: d.number, environment: d.environment }
}

/**
 * A catalogue app's new version did not start after its old one was stopped:
 * start the old one again. If that fails too it is left asleep, so the edge
 * shows the wake page and the next visit tries once more.
 */
async function restoreApp(old: Deployment, operationId: string) {
  old.merge({ sleepingAt: DateTime.now(), wakeRequestedAt: null })
  await old.save()
  try {
    await wakeDeployment(old, operationId)
  } catch (error) {
    logger.warn({ err: error, deployment: old.id }, 'could not restart the previous app version')
    if (old.hostname) await applyEdge(old.serverId, operationId).catch(() => {})
  }
}

/** Start a sleeping deployment's copies again, then send traffic back to them. */
export async function wakeDeployment(d: Deployment, operationId: string) {
  if (d.status !== 'active' || !d.sleepingAt) return { woken: false }
  const project = await Project.findOrFail(d.projectId)
  await assertActive(project)
  const build = await Build.findOrFail(d.buildId)
  const containerPort = containerPortFor(project, build)
  const env = await envFor(
    project,
    d.environment as Environment,
    containerPort,
    urlFor(d.hostname, d.port)
  )
  const labels = {
    'rootadmin.project': project.id,
    'rootadmin.deployment': d.id,
    'rootadmin.environment': d.environment,
  }
  const copies = replicasOf(d)
  const remote = copies.some((r) => r.serverId && r.serverId !== project.serverId)
  const image = remote ? await registryImage(build) : undefined
  const started: Replica[] = []
  for (const r of copies) {
    try {
      await runWeb(project, build, r, {
        env,
        labels,
        containerPort,
        operationId,
        remoteImage: image,
      })
      started.push(r)
    } catch (error) {
      for (const s of started) {
        await removeContainer(s.serverId ?? project.serverId, s.name, operationId)
      }
      d.wakeRequestedAt = null
      await d.save()
      throw new Error(`Copy ${r.name} did not start: ${(error as Error).message}`)
    }
  }
  // Workers were removed with the rest (a suspended customer's projects, M17).
  let workers: string[] = []
  if (d.environment === 'production' && d.workers && JSON.parse(d.workers).length) {
    try {
      workers = await startWorkers(project, build, d, env, labels, operationId)
    } catch (error) {
      for (const s of started) {
        await removeContainer(s.serverId ?? project.serverId, s.name, operationId)
      }
      d.wakeRequestedAt = null
      await d.save()
      throw error
    }
  }
  d.merge({
    sleepingAt: null,
    wokenAt: DateTime.now(),
    wakeRequestedAt: null,
    ...(workers.length ? { workers: JSON.stringify(workers) } : {}),
  })
  await d.save()
  if (d.hostname) await applyEdge(project.serverId, operationId)
  return { woken: true, deployment: d.number, environment: d.environment, copies: started.length }
}
