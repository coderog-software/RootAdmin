import vine from '@vinejs/vine'
import Project from '#models/project'
import { defineOperation } from '#app/operations/registry'
import vineHostname from '#app/operations/hostname'
import Build from '#models/build'
import EnvVar from '#models/env_var'
import Secret from '#models/secret'
import { referencesIn } from '#services/vault'
import Deployment from '#models/deployment'
import engine from '#services/operation_engine'
import { systemActor } from '#services/actor'
import { MAX_SLEEP_MINUTES, MIN_SLEEP_MINUTES, cannotSleep } from '#services/sleep'
import {
  MAX_REPLICAS,
  sleepDeployment,
  wakeDeployment,
  scaleProduction,
  DEPLOY_TIMEOUT_MS,
  ENVIRONMENTS,
  ENV_KEY,
  deploy,
  undeploy,
  teardown,
  type Environment,
} from '#services/deploys'
import {
  BRANCH,
  BUILD_TIMEOUT_MS,
  COMMIT,
  ROOT_DIR,
  normalizeRepoUrl,
  runBuild,
} from '#services/builds'
import { assertActive, assertProjectChange } from '#services/customer_limits'
import { denyCustomer } from '#app/operations/policy'
import { createProject } from '#services/project_setup'
import {
  COMPOSE_FILE,
  COMPOSE_SERVICE,
  PROJECT_RUNTIMES,
  oneCopy,
  oneCopyKind,
  type ProjectRuntime,
} from '#services/builds'
import { nodesOf } from '#services/fleet'

/** Project and build operations (M7). */

const httpsRepo = vine.createRule((value, _options, field) => {
  if (typeof value !== 'string' || !normalizeRepoUrl(value)) {
    field.report(
      'The {{ field }} must be an https:// Git URL without a username or password',
      'httpsRepo',
      field
    )
  }
})

defineOperation({
  name: 'project.create',
  version: 1,
  title: 'Create a project',
  description:
    'Links a Git repository and branch to a server. Pushes to the branch can then build automatically.',
  scope: 'projects:write',
  minRole: 'member',
  risk: 'medium',
  input: vine.create({
    name: vine.string().trim().minLength(2).maxLength(80),
    repoUrl: vine.string().trim().maxLength(300).use(httpsRepo()),
    branch: vine.string().trim().maxLength(200).regex(BRANCH),
    serverId: vine.string().uuid(),
    rootDir: vine.string().trim().maxLength(200).regex(ROOT_DIR).optional(),
    gitToken: vine.string().trim().maxLength(500).optional(),
    customerId: vine.string().uuid().optional(),
  }),
  fields: [
    { name: 'name', label: 'Name', type: 'text' },
    {
      name: 'repoUrl',
      label: 'Repository',
      type: 'text',
      help: 'https URL, e.g. https://github.com/acme/web.git',
    },
    { name: 'branch', label: 'Branch', type: 'text', help: 'e.g. main' },
    { name: 'serverId', label: 'Build on server', type: 'server' },
    {
      name: 'rootDir',
      label: 'Root directory',
      type: 'text',
      optional: true,
      help: 'Folder inside the repo to build. Leave empty for the root.',
    },
    {
      name: 'gitToken',
      label: 'Access token',
      type: 'text',
      sensitive: true,
      optional: true,
      help: 'Only for private repos: a read-only token. Stored encrypted.',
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
  async run(
    input: {
      name: string
      repoUrl: string
      branch: string
      serverId: string
      rootDir?: string
      gitToken?: string
      customerId?: string
    },
    ctx
  ) {
    const { project, server } = await createProject(input, ctx.actor.id)
    return { projectId: project.id, slug: project.slug, server: server.name }
  },
})

defineOperation({
  name: 'project.build',
  version: 1,
  title: 'Build a project',
  description:
    'Clones the branch on the project server and builds a Docker image. Uses the repo Dockerfile, or one generated for Node and static sites.',
  scope: 'projects:write',
  minRole: 'member',
  risk: 'medium',
  input: vine.create({
    projectId: vine.string().uuid(),
    branch: vine.string().trim().maxLength(200).regex(BRANCH).optional(),
    commit: vine.string().trim().toLowerCase().regex(COMMIT).optional(),
  }),
  fields: [
    { name: 'projectId', label: 'Project id', type: 'text' },
    {
      name: 'branch',
      label: 'Branch',
      type: 'text',
      optional: true,
      help: 'Leave empty for the production branch. Other branches deploy as previews.',
    },
    {
      name: 'commit',
      label: 'Commit',
      type: 'text',
      optional: true,
      help: 'Full commit SHA. Leave empty for the latest on the branch.',
    },
  ],
  idempotent: false,
  maxAttempts: 1,
  timeoutMs: BUILD_TIMEOUT_MS + DEPLOY_TIMEOUT_MS + 60_000,
  async run(input: { projectId: string; branch?: string; commit?: string }, ctx) {
    const project = await Project.find(input.projectId)
    if (!project) throw new Error('Project not found')
    const build = await runBuild(project, {
      operationId: ctx.operationId,
      trigger: ctx.actor.kind === 'system' ? 'webhook' : 'manual',
      branch: input.branch ?? null,
      commit: input.commit ?? null,
      triggeredById: ctx.actor.id,
    })
    const result = {
      buildId: build.id,
      number: build.number,
      commit: build.commitSha,
      framework: build.framework,
      image: build.image,
      deployment: null as null | { id: string; environment: string; hostname: string | null },
    }
    // Auto-deploy: the production branch to production, other branches to a
    // preview when the project has a preview domain.
    const environment: Environment | null =
      build.branch === project.branch ? 'production' : project.previewDomain ? 'preview' : null
    if (project.autoDeploy && environment) {
      const d = await deploy(project, build, {
        environment,
        operationId: ctx.operationId,
        actorId: ctx.actor.id,
      })
      result.deployment = { id: d.id, environment, hostname: d.hostname }
    }
    return result
  },
})

defineOperation({
  name: 'project.delete',
  version: 1,
  title: 'Delete a project',
  description:
    'Stops the project everywhere and deletes it with its build history. Images already built stay on the server, and so do its data volumes unless you also delete the data, which cannot be undone.',
  scope: 'projects:write',
  minRole: 'member',
  risk: 'high',
  input: vine.create({
    projectId: vine.string().uuid(),
    deleteData: vine.boolean().optional(),
  }),
  fields: [
    { name: 'projectId', label: 'Project id', type: 'text' },
    {
      name: 'deleteData',
      label: 'Also delete its data volumes',
      type: 'boolean',
      optional: true,
      help: 'Compose stacks and catalogue apps. Permanent. Leave off to keep them.',
    },
  ],
  idempotent: true,
  maxAttempts: 1,
  async run(input: { projectId: string; deleteData?: boolean }, ctx) {
    const project = await Project.find(input.projectId)
    if (!project) return { removed: false }
    const { stopped, volumes } = await teardown(project, ctx.operationId, !!input.deleteData)
    await project.delete()
    return { removed: true, slug: project.slug, stopped, volumesDeleted: volumes }
  },
})

const envField = {
  name: 'environment',
  label: 'Environment',
  type: 'select',
  options: ENVIRONMENTS,
} as const

defineOperation({
  name: 'project.deploy',
  version: 1,
  title: 'Deploy a build',
  description:
    'Runs a successful build as a container and moves the environment traffic to it once it is healthy. Deploying an older build is an instant rollback.',
  scope: 'projects:write',
  minRole: 'member',
  risk: 'medium',
  input: vine.create({
    projectId: vine.string().uuid(),
    buildId: vine.string().uuid(),
    environment: vine.enum(ENVIRONMENTS),
  }),
  fields: [
    { name: 'projectId', label: 'Project id', type: 'text' },
    { name: 'buildId', label: 'Build id', type: 'text' },
    envField,
  ],
  idempotent: false,
  maxAttempts: 1,
  timeoutMs: DEPLOY_TIMEOUT_MS + 60_000,
  async run(input: { projectId: string; buildId: string; environment: Environment }, ctx) {
    const project = await Project.find(input.projectId)
    if (!project) throw new Error('Project not found')
    const build = await Build.find(input.buildId)
    if (!build) throw new Error('Build not found')
    const d = await deploy(project, build, {
      environment: input.environment,
      operationId: ctx.operationId,
      actorId: ctx.actor.id,
    })
    return {
      deploymentId: d.id,
      number: d.number,
      build: build.number,
      environment: d.environment,
      hostname: d.hostname,
      container: d.container,
    }
  },
})

defineOperation({
  name: 'project.scale',
  version: 1,
  title: 'Scale production',
  description:
    'Sets how many copies of the web container production runs on its server, load balanced by the edge. Applies to the live deployment right away (new copies pass their health check first) and to every later deploy. Previews always run one copy.',
  scope: 'projects:write',
  minRole: 'member',
  risk: 'medium',
  input: vine.create({
    projectId: vine.string().uuid(),
    replicas: vine.number().withoutDecimals().min(1).max(MAX_REPLICAS),
  }),
  fields: [
    { name: 'projectId', label: 'Project id', type: 'text' },
    { name: 'replicas', label: `Copies (1 to ${MAX_REPLICAS})`, type: 'text' },
  ],
  idempotent: true,
  maxAttempts: 1,
  timeoutMs: DEPLOY_TIMEOUT_MS + 60_000,
  async run(input: { projectId: string; replicas: number }, ctx) {
    const project = await Project.find(input.projectId)
    if (!project) throw new Error('Project not found')
    await assertActive(project)
    const replicas = project.replicas
    await assertProjectChange(project, () => (project.replicas = input.replicas))
    project.replicas = replicas // scaleProduction saves the new count itself
    return scaleProduction(project, input.replicas, ctx.operationId)
  },
})

defineOperation({
  name: 'project.undeploy',
  version: 1,
  title: 'Stop an environment',
  description: 'Removes the containers and route of a production or preview environment.',
  scope: 'projects:write',
  minRole: 'member',
  risk: 'high',
  input: vine.create({
    projectId: vine.string().uuid(),
    environment: vine.enum(ENVIRONMENTS),
    branch: vine.string().trim().maxLength(200).regex(BRANCH),
  }),
  fields: [
    { name: 'projectId', label: 'Project id', type: 'text' },
    envField,
    { name: 'branch', label: 'Branch', type: 'text' },
  ],
  idempotent: true,
  async run(input: { projectId: string; environment: Environment; branch: string }, ctx) {
    const project = await Project.find(input.projectId)
    if (!project) throw new Error('Project not found')
    return undeploy(project, input.environment, input.branch, ctx.operationId)
  },
})

defineOperation({
  name: 'project.configure',
  version: 1,
  title: 'Change project settings',
  description:
    "Sets the production domain, preview domain, container port, auto-deploy and runtime (automatic, native without Docker, Docker, or the repository's own Docker Compose file). Takes effect on the next build or deploy.",
  scope: 'projects:write',
  minRole: 'member',
  risk: 'medium',
  input: vine.create({
    projectId: vine.string().uuid(),
    productionDomain: vineHostname().nullable().optional(),
    previewDomain: vineHostname().nullable().optional(),
    containerPort: vine.number().withoutDecimals().min(1).max(65535).nullable().optional(),
    autoDeploy: vine.boolean().optional(),
    healthPath: vine
      .string()
      .trim()
      .regex(/^\/[A-Za-z0-9._~/%-]{0,200}$/)
      .nullable()
      .optional(),
    memoryMb: vine.number().withoutDecimals().min(32).max(1048576).nullable().optional(),
    cpus: vine.number().min(0.05).max(256).nullable().optional(),
    runtime: vine.enum(PROJECT_RUNTIMES).optional(),
    composeFile: vine.string().trim().maxLength(200).regex(COMPOSE_FILE).nullable().optional(),
    composeService: vine.string().trim().toLowerCase().regex(COMPOSE_SERVICE).nullable().optional(),
  }),
  fields: [
    { name: 'projectId', label: 'Project id', type: 'text' },
    {
      name: 'runtime',
      label: 'Runtime',
      type: 'select',
      options: [...PROJECT_RUNTIMES],
      optional: true,
      help: "auto: native (no Docker) when the server can; docker: always a container; compose: the repo's own compose file",
    },
    {
      name: 'composeFile',
      label: 'Compose file',
      type: 'text',
      optional: true,
      help: 'compose runtime: path in the root directory; empty for compose.yaml or docker-compose.yml',
    },
    {
      name: 'composeService',
      label: 'Web service',
      type: 'text',
      optional: true,
      help: 'compose runtime: the service that gets web traffic; empty for the only one, or "web"',
    },
    { name: 'productionDomain', label: 'Production domain', type: 'text', optional: true },
    { name: 'previewDomain', label: 'Preview domain', type: 'text', optional: true },
    { name: 'containerPort', label: 'Container port', type: 'text', optional: true },
    { name: 'autoDeploy', label: 'Deploy on push', type: 'boolean', optional: true },
    { name: 'healthPath', label: 'Health check path', type: 'text', optional: true },
    { name: 'memoryMb', label: 'Memory limit (MB)', type: 'text', optional: true },
    { name: 'cpus', label: 'CPU limit (cores)', type: 'text', optional: true },
  ],
  idempotent: true,
  maxAttempts: 1,
  async run(
    input: {
      projectId: string
      productionDomain?: string | null
      previewDomain?: string | null
      containerPort?: number | null
      autoDeploy?: boolean
      healthPath?: string | null
      memoryMb?: number | null
      cpus?: number | null
      runtime?: ProjectRuntime
      composeFile?: string | null
      composeService?: string | null
    },
    _ctx
  ) {
    const project = await Project.find(input.projectId)
    if (!project) throw new Error('Project not found')
    if (input.productionDomain !== undefined) project.productionDomain = input.productionDomain
    if (input.runtime !== undefined) {
      if (project.app && input.runtime !== 'docker' && input.runtime !== 'auto') {
        throw new Error(`${project.name} runs a catalogue app, which needs Docker`)
      }
      if (input.runtime === 'compose' && !project.app) {
        // A stack keeps its data in volumes on one server: one copy, no previews.
        if (project.replicas > 1 || nodesOf(project).length) {
          throw new Error('A compose project runs one copy on one server: scale it to 1 copy first')
        }
        if (input.previewDomain ?? project.previewDomain) {
          throw new Error('A compose project has no previews: remove the preview domain first')
        }
      }
      if (input.runtime === 'native' && nodesOf(project).length) {
        throw new Error('A project on several servers needs Docker: take it off the others first')
      }
      project.runtime = input.runtime
    }
    if (input.previewDomain && oneCopy(project)) {
      throw new Error(`${project.name} runs ${oneCopyKind(project)}, which has no previews`)
    }
    if (input.composeFile !== undefined) project.composeFile = input.composeFile || null
    if (input.composeService !== undefined) project.composeService = input.composeService || null
    if (input.previewDomain !== undefined) project.previewDomain = input.previewDomain
    if (input.containerPort !== undefined) project.containerPort = input.containerPort
    if (input.autoDeploy !== undefined) project.autoDeploy = input.autoDeploy
    if (input.healthPath !== undefined) project.healthPath = input.healthPath
    await assertProjectChange(project, () => {
      if (input.memoryMb !== undefined) project.memoryMb = input.memoryMb
      if (input.cpus !== undefined) project.cpus = input.cpus
    })
    await project.save()
    return {
      healthPath: project.healthPath,
      memoryMb: project.memoryMb,
      cpus: project.cpus,
      productionDomain: project.productionDomain,
      previewDomain: project.previewDomain,
      containerPort: project.containerPort,
      autoDeploy: project.autoDeploy,
      runtime: project.runtime,
      composeFile: project.composeFile,
      composeService: project.composeService,
    }
  },
})

defineOperation({
  name: 'project.env.set',
  version: 1,
  title: 'Set an environment variable',
  description:
    'Stores a variable (encrypted) for production or previews. Used from the next deploy. Write ${secret:NAME} to use a secret from the vault.',
  scope: 'projects:write',
  minRole: 'member',
  risk: 'medium',
  input: vine.create({
    projectId: vine.string().uuid(),
    environment: vine.enum(ENVIRONMENTS),
    key: vine.string().trim().regex(ENV_KEY),
    value: vine
      .string()
      .maxLength(32 * 1024)
      .regex(/^[^\r\n\0]*$/),
  }),
  fields: [
    { name: 'projectId', label: 'Project id', type: 'text' },
    envField,
    { name: 'key', label: 'Name', type: 'text', help: 'e.g. DATABASE_URL' },
    { name: 'value', label: 'Value', type: 'text', sensitive: true, help: 'One line.' },
  ],
  idempotent: true,
  // A bad value (such as an unknown secret) will not fix itself on a retry.
  maxAttempts: 1,
  async run(input: { projectId: string; environment: Environment; key: string; value: string }) {
    const project = await Project.find(input.projectId)
    if (!project) throw new Error('Project not found')
    // A ${secret:NAME} reference must point at a secret this project can see.
    const visible = await Secret.visibleTo(project.id)
    const missing = referencesIn(input.value).filter((n) => !visible.has(n))
    if (missing.length) throw new Error(`Secret ${missing.join(', ')} is not in the vault`)
    const existing = await EnvVar.query()
      .where('project_id', project.id)
      .where('environment', input.environment)
      .where('key', input.key)
      .first()
    const v = existing ?? new EnvVar()
    v.merge({ projectId: project.id, environment: input.environment, key: input.key })
    v.setValue(input.value)
    await v.save()
    return { key: input.key, environment: input.environment, updated: !!existing }
  },
})

defineOperation({
  name: 'project.env.unset',
  version: 1,
  title: 'Remove an environment variable',
  description: 'Deletes a variable. Used from the next deploy.',
  scope: 'projects:write',
  minRole: 'member',
  risk: 'medium',
  input: vine.create({
    projectId: vine.string().uuid(),
    environment: vine.enum(ENVIRONMENTS),
    key: vine.string().trim().regex(ENV_KEY),
  }),
  fields: [
    { name: 'projectId', label: 'Project id', type: 'text' },
    envField,
    { name: 'key', label: 'Name', type: 'text' },
  ],
  idempotent: true,
  async run(input: { projectId: string; environment: Environment; key: string }) {
    const removed = await EnvVar.query()
      .where('project_id', input.projectId)
      .where('environment', input.environment)
      .where('key', input.key)
      .delete()
    return { key: input.key, removed: Number(removed[0] ?? removed) > 0 }
  },
})

// ---- Scale to zero (M16 part 3) ----

defineOperation({
  name: 'project.sleep.set',
  version: 1,
  title: 'Sleep when idle',
  description: `Stops a project's containers after this many minutes without requests (${MIN_SLEEP_MINUTES} to ${MAX_SLEEP_MINUTES}), production and previews alike. The first request after that shows a short "Starting…" page while the project starts again. 0 turns it off. Projects with workers cannot sleep.`,
  scope: 'projects:write',
  minRole: 'member',
  risk: 'medium',
  input: vine.create({
    projectId: vine.string().uuid(),
    minutes: vine.number().withoutDecimals().min(0).max(MAX_SLEEP_MINUTES),
  }),
  fields: [
    { name: 'projectId', label: 'Project id', type: 'text' },
    { name: 'minutes', label: 'Minutes without requests (0 = never sleep)', type: 'text' },
  ],
  idempotent: true,
  maxAttempts: 1,
  async run(input: { projectId: string; minutes: number }) {
    const project = await Project.find(input.projectId)
    if (!project) throw new Error('Project not found')
    if (input.minutes > 0 && input.minutes < MIN_SLEEP_MINUTES) {
      throw new Error(`Sleep after at least ${MIN_SLEEP_MINUTES} minutes`)
    }
    if (input.minutes > 0) {
      const why = await cannotSleep(project)
      if (why) throw new Error(why)
    }
    const before = project.sleepAfterMinutes
    project.sleepAfterMinutes = input.minutes || null
    await project.save()
    let woken = 0
    if (!input.minutes) {
      // Turning it off wakes whatever sleeps now.
      const asleep = await Deployment.query()
        .where('project_id', project.id)
        .where('status', 'active')
        .whereNotNull('sleeping_at')
      for (const d of asleep) {
        await engine.request(
          'project.wake',
          { projectId: project.id, deploymentId: d.id },
          { ...systemActor, name: 'Scale to zero' }
        )
        woken++
      }
    }
    return { sleepAfterMinutes: project.sleepAfterMinutes, before, waking: woken }
  },
})

const deploymentInput = vine.create({
  projectId: vine.string().uuid(),
  deploymentId: vine.string().uuid().optional(),
})

async function liveDeployments(input: { projectId: string; deploymentId?: string }) {
  const project = await Project.find(input.projectId)
  if (!project) throw new Error('Project not found')
  const q = Deployment.query().where('project_id', project.id).where('status', 'active')
  if (input.deploymentId) q.where('id', input.deploymentId)
  return q.orderBy('number')
}

defineOperation({
  name: 'project.sleep',
  version: 1,
  title: 'Put a project to sleep',
  description:
    'Stops the containers of a project\'s live deployments (or one of them) now. Their hostnames show a "Starting…" page and the first request wakes them.',
  scope: 'projects:write',
  minRole: 'member',
  risk: 'medium',
  input: deploymentInput,
  fields: [{ name: 'projectId', label: 'Project id', type: 'text' }],
  idempotent: true,
  maxAttempts: 1,
  timeoutMs: 10 * 60_000,
  async run(input: { projectId: string; deploymentId?: string }, ctx) {
    const project = await Project.findOrFail(input.projectId)
    const why = await cannotSleep(project)
    if (why) throw new Error(why)
    const out = []
    for (const d of await liveDeployments(input)) {
      if (!d.hostname) continue // no hostname, nothing could wake it
      out.push(await sleepDeployment(d, ctx.operationId))
    }
    return { deployments: out }
  },
})

defineOperation({
  name: 'project.wake',
  version: 1,
  title: 'Wake a project',
  description:
    "Starts the containers of a project's sleeping deployments (or one of them) again; each passes its health check before traffic returns to it.",
  scope: 'projects:write',
  minRole: 'member',
  risk: 'low',
  input: deploymentInput,
  fields: [{ name: 'projectId', label: 'Project id', type: 'text' }],
  idempotent: true,
  maxAttempts: 1,
  timeoutMs: DEPLOY_TIMEOUT_MS + 60_000,
  async run(input: { projectId: string; deploymentId?: string }, ctx) {
    const out = []
    for (const d of await liveDeployments(input)) out.push(await wakeDeployment(d, ctx.operationId))
    return { deployments: out }
  },
})
