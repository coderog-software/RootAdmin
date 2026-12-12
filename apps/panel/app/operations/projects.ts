import vine from '@vinejs/vine'
import Project from '#models/project'
import Server from '#models/server'
import { defineOperation } from '#app/operations/registry'
import {
  BRANCH,
  BUILD_TIMEOUT_MS,
  COMMIT,
  ROOT_DIR,
  normalizeRepoUrl,
  runBuild,
  uniqueSlug,
} from '#services/builds'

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
  ],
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
    },
    ctx
  ) {
    const server = await Server.find(input.serverId)
    if (!server) throw new Error('Server not found')
    const project = new Project()
    project.merge({
      name: input.name,
      slug: await uniqueSlug(input.name),
      repoUrl: normalizeRepoUrl(input.repoUrl)!,
      branch: input.branch,
      rootDir: input.rootDir ?? '',
      serverId: server.id,
      createdById: ctx.actor.id,
    })
    project.rotateWebhookSecret()
    project.setGitToken(input.gitToken || null)
    await project.save()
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
    commit: vine.string().trim().toLowerCase().regex(COMMIT).optional(),
  }),
  fields: [
    { name: 'projectId', label: 'Project id', type: 'text' },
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
  timeoutMs: BUILD_TIMEOUT_MS + 60_000,
  async run(input: { projectId: string; commit?: string }, ctx) {
    const project = await Project.find(input.projectId)
    if (!project) throw new Error('Project not found')
    const build = await runBuild(project, {
      operationId: ctx.operationId,
      trigger: ctx.actor.kind === 'system' ? 'webhook' : 'manual',
      commit: input.commit ?? null,
      triggeredById: ctx.actor.id,
    })
    return {
      buildId: build.id,
      number: build.number,
      commit: build.commitSha,
      framework: build.framework,
      image: build.image,
    }
  },
})

defineOperation({
  name: 'project.delete',
  version: 1,
  title: 'Delete a project',
  description:
    'Deletes the project and its build history. Images already built stay on the server.',
  scope: 'projects:write',
  minRole: 'member',
  risk: 'high',
  input: vine.create({ projectId: vine.string().uuid() }),
  fields: [{ name: 'projectId', label: 'Project id', type: 'text' }],
  idempotent: true,
  async run(input: { projectId: string }) {
    const project = await Project.find(input.projectId)
    if (!project) return { removed: false }
    await project.delete()
    return { removed: true, slug: project.slug }
  },
})
