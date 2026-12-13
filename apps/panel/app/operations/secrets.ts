import vine from '@vinejs/vine'
import Project from '#models/project'
import Secret from '#models/secret'
import { defineOperation } from '#app/operations/registry'
import { MAX_SECRET_BYTES, SECRET_NAME } from '#services/vault'

/** Security centre, part 3 (M15): the secrets vault. Values are write-only. */

const projectField = {
  name: 'projectId',
  label: 'Project id',
  type: 'text',
  optional: true,
  help: 'Leave empty for a shared secret that every project can use.',
} as const

async function projectOrNull(projectId?: string | null) {
  if (!projectId) return null
  const project = await Project.find(projectId)
  if (!project) throw new Error('Project not found')
  return project
}

const findSecret = (name: string, projectId: string | null) =>
  Secret.query()
    .where('name', name)
    .where((q) => (projectId ? q.where('project_id', projectId) : q.whereNull('project_id')))
    .first()

defineOperation({
  name: 'secret.set',
  version: 1,
  title: 'Store a secret',
  description:
    'Adds a secret to the vault or replaces its value (a new version). Projects use it as ${secret:NAME} in an environment variable, filled in at the next deploy. The value can never be read back.',
  scope: 'secrets:write',
  minRole: 'admin',
  risk: 'high',
  input: vine.create({
    name: vine.string().trim().regex(SECRET_NAME),
    projectId: vine.string().uuid().optional().nullable(),
    value: vine
      .string()
      .minLength(1)
      .maxLength(MAX_SECRET_BYTES)
      .regex(/^[^\r\n\0]*$/),
    description: vine.string().trim().maxLength(200).optional().nullable(),
  }),
  fields: [
    { name: 'name', label: 'Name', type: 'text', help: 'Capitals, digits and _, e.g. STRIPE_KEY' },
    projectField,
    { name: 'value', label: 'Value', type: 'text', sensitive: true, help: 'One line.' },
    { name: 'description', label: 'Note', type: 'text', optional: true },
  ],
  idempotent: true,
  maxAttempts: 1,
  async run(
    input: { name: string; projectId?: string | null; value: string; description?: string | null },
    ctx
  ) {
    const project = await projectOrNull(input.projectId)
    const existing = await findSecret(input.name, project?.id ?? null)
    const s = existing ?? new Secret()
    s.merge({ name: input.name, projectId: project?.id ?? null, updatedById: ctx.actor.id })
    if (input.description !== undefined) s.description = input.description || null
    s.setValue(input.value)
    await s.save()
    return {
      name: s.name,
      project: project?.name ?? null,
      version: s.version,
      created: !existing,
      note: 'Running deployments keep the old value until they are deployed again.',
    }
  },
})

defineOperation({
  name: 'secret.remove',
  version: 1,
  title: 'Remove a secret',
  description:
    'Deletes a secret from the vault. Refused while an environment variable still refers to it, unless force is on (deploys of those projects will then fail until it is added back).',
  scope: 'secrets:write',
  minRole: 'admin',
  risk: 'high',
  input: vine.create({
    name: vine.string().trim().regex(SECRET_NAME),
    projectId: vine.string().uuid().optional().nullable(),
    force: vine.boolean().optional(),
  }),
  fields: [
    { name: 'name', label: 'Name', type: 'text' },
    projectField,
    { name: 'force', label: 'Remove even if in use', type: 'boolean', optional: true },
  ],
  idempotent: true,
  maxAttempts: 1,
  async run(input: { name: string; projectId?: string | null; force?: boolean }) {
    const project = await projectOrNull(input.projectId)
    const s = await findSecret(input.name, project?.id ?? null)
    if (!s) return { name: input.name, removed: false }
    const found = await usesOf(s)
    const uses = found.map((u) => `${u.project}/${u.environment}/${u.key}`)
    if (uses.length && !input.force) {
      throw new Error(`${s.name} is still used by ${uses.join(', ')}; remove those first or force`)
    }
    await s.delete()
    return { name: s.name, removed: true, wasUsedBy: uses }
  },
})

defineOperation({
  name: 'secret.list',
  version: 1,
  title: 'List secrets',
  description:
    'Names of the secrets in the vault, which project each belongs to, its version, when it was last changed and used, and where it is used. Never the values.',
  scope: 'projects:read',
  minRole: 'member',
  risk: 'low',
  input: vine.create({ projectId: vine.string().uuid().optional().nullable() }),
  fields: [projectField],
  idempotent: true,
  maxAttempts: 1,
  async run(input: { projectId?: string | null }) {
    return listSecrets(input.projectId ?? null)
  },
})

/** Every secret (or those one project sees), with where it is used. Never values. */
export async function listSecrets(projectId: string | null) {
  const rows = projectId
    ? await Secret.query()
        .where((q) => q.whereNull('project_id').orWhere('project_id', projectId))
        .orderBy('name')
    : await Secret.query().orderBy('name')
  const context = await usageContext()
  const list = []
  for (const s of rows) {
    list.push({
      id: s.id,
      name: s.name,
      projectId: s.projectId,
      project: s.projectId ? (context.names.get(s.projectId) ?? null) : null,
      description: s.description,
      version: s.version,
      updatedAt: (s.updatedAt ?? s.createdAt).toISO(),
      lastUsedAt: s.lastUsedAt?.toISO() ?? null,
      usedBy: await usesOf(s, context),
    })
  }
  return list
}

/** What usesOf needs, loaded once for a whole list. */
async function usageContext() {
  const projects = await Project.query().select('id', 'name')
  const copies = await Secret.query().whereNotNull('project_id').select('name', 'project_id')
  return {
    names: new Map(projects.map((p) => [p.id, p.name])),
    usage: await Secret.usage(),
    // name:projectId of project secrets, which hide the shared one of that name.
    overrides: new Set(copies.map((c) => `${c.name}:${c.projectId}`)),
  }
}
type UsageContext = Awaited<ReturnType<typeof usageContext>>

/**
 * Environment variables that would get this secret's value: those of its own
 * project, or for a shared secret, those of projects without their own copy.
 */
async function usesOf(s: Secret, context?: UsageContext) {
  const { names, usage, overrides } = context ?? (await usageContext())
  return (usage.get(s.name) ?? [])
    .filter((u) =>
      s.projectId ? u.projectId === s.projectId : !overrides.has(`${s.name}:${u.projectId}`)
    )
    .map((u) => ({
      projectId: u.projectId,
      project: names.get(u.projectId) ?? u.projectId,
      environment: u.environment,
      key: u.key,
    }))
}
