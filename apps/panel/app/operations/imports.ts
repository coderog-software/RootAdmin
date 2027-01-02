import vine from '@vinejs/vine'
import EnvVar from '#models/env_var'
import Project from '#models/project'
import User from '#models/user'
import { defineOperation } from '#app/operations/registry'
import { denyCustomer } from '#app/operations/policy'
import {
  MAX_SOURCES,
  PROVIDERS,
  type Provider,
  describeSource,
  listSources,
  readSource,
} from '#services/imports'
import { createProject } from '#services/project_setup'
import engine from '#services/operation_engine'
import { actorFromUser } from '#services/actor'

/**
 * Imports from Vercel and Netlify (M18). import.preview lists what an
 * account holds (names only); import.run creates projects here from the
 * chosen ones, with their variables, and starts their first builds.
 */

const providerField = {
  name: 'provider',
  label: 'From',
  type: 'select',
  options: PROVIDERS,
} as const
const tokenField = {
  name: 'token',
  label: 'API token',
  type: 'text',
  sensitive: true,
  help: 'Used for this import only; never stored. A read-only token is enough.',
} as const
const teamField = {
  name: 'teamId',
  label: 'Vercel team id',
  type: 'text',
  optional: true,
  help: 'Only for projects of a Vercel team.',
} as const
const TEAM = /^[A-Za-z0-9_-]{1,100}$/

defineOperation({
  name: 'import.preview',
  version: 1,
  title: 'Find projects to import',
  description:
    'Lists the projects on a Vercel or Netlify account with their repository, branch, root directory, domains and variable names (never values), and what cannot be carried over. The token is used once and not stored.',
  scope: 'projects:write',
  minRole: 'member',
  risk: 'low',
  input: vine.create({
    provider: vine.enum(PROVIDERS),
    token: vine.string().trim().minLength(8).maxLength(500),
    teamId: vine.string().trim().regex(TEAM).optional(),
  }),
  fields: [providerField, tokenField, teamField],
  idempotent: true,
  maxAttempts: 1,
  timeoutMs: 5 * 60_000,
  async run(input: { provider: Provider; token: string; teamId?: string }) {
    const sources = await listSources(input.provider, input.token, input.teamId)
    return { provider: input.provider, projects: sources.map(describeSource) }
  },
})

defineOperation({
  name: 'import.run',
  version: 1,
  title: 'Import projects',
  description:
    'Creates a project here for each chosen Vercel project or Netlify site, with its repository, branch, root directory and the variable values the provider reveals, then starts its first build. Domains are attached only when asked, because they stay on the old host until their DNS points here. The token is used once and not stored.',
  scope: 'projects:write',
  minRole: 'member',
  risk: 'medium',
  input: vine.create({
    provider: vine.enum(PROVIDERS),
    token: vine.string().trim().minLength(8).maxLength(500),
    teamId: vine.string().trim().regex(TEAM).optional(),
    sourceIds: vine
      .array(
        vine
          .string()
          .trim()
          .regex(/^[A-Za-z0-9_.-]{1,100}$/)
      )
      .minLength(1)
      .maxLength(50)
      .distinct(),
    serverId: vine.string().uuid(),
    gitToken: vine.string().trim().maxLength(500).optional(),
    customerId: vine.string().uuid().optional(),
    domains: vine.boolean().optional(),
    build: vine.boolean().optional(),
  }),
  fields: [
    providerField,
    tokenField,
    teamField,
    {
      name: 'sourceIds',
      label: 'Project ids (JSON list)',
      type: 'json',
      help: 'From import.preview',
    },
    { name: 'serverId', label: 'Build on server', type: 'server' },
    {
      name: 'gitToken',
      label: 'Git access token',
      type: 'text',
      sensitive: true,
      optional: true,
      help: 'Only for private repositories: a read-only token, stored encrypted on each project.',
    },
    {
      name: 'customerId',
      label: 'Hosting customer id',
      type: 'text',
      optional: true,
      help: "Counts against that customer's package (admins only).",
    },
    {
      name: 'domains',
      label: 'Attach their domains',
      type: 'boolean',
      optional: true,
      help: 'Point their DNS at the server first, or HTTPS cannot be set up.',
    },
    { name: 'build', label: 'Build and deploy now', type: 'boolean', optional: true },
  ],
  authorize: denyCustomer,
  idempotent: false,
  maxAttempts: 1,
  timeoutMs: 10 * 60_000,
  async run(
    input: {
      provider: Provider
      token: string
      teamId?: string
      sourceIds: string[]
      serverId: string
      gitToken?: string
      customerId?: string
      domains?: boolean
      build?: boolean
    },
    ctx
  ) {
    if (input.sourceIds.length > MAX_SOURCES) throw new Error('Too many projects')
    const requester = ctx.actor.id ? await User.find(ctx.actor.id) : null
    const results = []
    for (const id of input.sourceIds) {
      // Each project on its own: one that fails does not stop the others.
      try {
        const source = await readSource(input.provider, input.token, id, input.teamId)
        if (!source.repoUrl) throw new Error('It is not connected to a Git repository')
        const { project } = await createProject(
          {
            name: source.name.slice(0, 80),
            repoUrl: source.repoUrl,
            branch: source.branch,
            rootDir: source.rootDir || undefined,
            serverId: input.serverId,
            gitToken: input.gitToken,
            customerId: input.customerId,
          },
          ctx.actor.id
        )
        let variables = 0
        for (const v of source.vars) {
          for (const environment of ['production', 'preview'] as const) {
            const value = v[environment]
            if (value === null || value.includes('\n') || value.length > 32_768) continue
            const row = new EnvVar()
            row.merge({ projectId: project.id, environment, key: v.key })
            row.setValue(value)
            await row.save()
            variables++
          }
        }
        let domain: string | null = null
        if (input.domains && source.domains.length) {
          const taken = await Project.query()
            .where('production_domain', source.domains[0])
            .whereNot('id', project.id)
            .first()
          if (!taken) {
            domain = source.domains[0]
            project.productionDomain = domain
            await project.save()
          }
        }
        let buildOperationId: string | null = null
        if (input.build !== false && requester) {
          const { operation } = await engine.request(
            'project.build',
            { projectId: project.id },
            actorFromUser(requester, 'system')
          )
          buildOperationId = operation.id
        }
        results.push({
          sourceId: id,
          name: source.name,
          imported: true,
          projectId: project.id,
          slug: project.slug,
          repoUrl: source.repoUrl,
          variables,
          domain,
          setByHand: source.hidden,
          skipped: source.skipped,
          notes: source.notes,
          buildOperationId,
        })
      } catch (error) {
        results.push({ sourceId: id, imported: false, error: (error as Error).message })
      }
    }
    return {
      provider: input.provider,
      imported: results.filter((r) => r.imported).length,
      failed: results.filter((r) => !r.imported).length,
      projects: results,
    }
  },
})
