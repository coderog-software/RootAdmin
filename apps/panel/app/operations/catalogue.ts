import { randomBytes } from 'node:crypto'
import vine from '@vinejs/vine'
import EnvVar from '#models/env_var'
import User from '#models/user'
import { defineOperation } from '#app/operations/registry'
import { denyCustomer } from '#app/operations/policy'
import {
  TEMPLATES,
  describeTemplate,
  findTemplate,
  sourceOf,
  type TemplateEnv,
} from '#app/catalogue/templates'
import { ENVIRONMENTS } from '#services/deploys'
import { createAddon, createProject, linkAddon } from '#services/project_setup'
import engine from '#services/operation_engine'
import { actorFromUser, type Actor } from '#services/actor'
import { ADDON_TIMEOUT_MS } from '#services/addons'

/**
 * The template catalogue (M18 part 1). A template is a project plus the
 * add-ons, links and variables it needs; deploying one does all of that,
 * then asks for the first build, which deploys to production.
 */

const TEMPLATE_IDS = TEMPLATES.map((t) => t.id)

function valueFor(e: TemplateEnv) {
  if ('value' in e) return e.value
  const bytes = randomBytes(32)
  return e.generate === 'laravel-key' ? `base64:${bytes.toString('base64')}` : bytes.toString('hex')
}

defineOperation({
  name: 'catalogue.list',
  version: 1,
  title: 'List templates',
  description:
    'Templates you can deploy with template.deploy: where their code comes from, the add-ons they create and the variables they set.',
  scope: 'projects:read',
  minRole: 'viewer',
  risk: 'low',
  input: vine.create({}),
  fields: [],
  idempotent: true,
  async run() {
    return { templates: TEMPLATES.map(describeTemplate) }
  },
})

defineOperation({
  name: 'template.deploy',
  version: 1,
  title: 'Deploy a template',
  description:
    'Creates a project from a catalogue template on a server, with its add-ons (linked) and variables (secrets generated fresh), then starts the first build, which deploys to production. Templates with add-ons also need the databases:write scope, like addon.create.',
  scope: 'projects:write',
  minRole: 'member',
  risk: 'medium',
  input: vine.create({
    templateId: vine.enum(TEMPLATE_IDS),
    name: vine.string().trim().minLength(2).maxLength(80),
    serverId: vine.string().uuid(),
    customerId: vine.string().uuid().optional(),
  }),
  fields: [
    { name: 'templateId', label: 'Template', type: 'select', options: TEMPLATE_IDS },
    { name: 'name', label: 'Project name', type: 'text', help: 'e.g. My blog' },
    { name: 'serverId', label: 'Server id', type: 'text' },
    {
      name: 'customerId',
      label: 'Hosting customer id',
      type: 'text',
      optional: true,
      help: "Counts against that customer's package (admins only).",
    },
  ],
  authorize(input: { templateId: string; customerId?: string }, actor: Actor) {
    const template = findTemplate(input.templateId)
    // It also creates add-ons, so a token needs what addon.create needs.
    if (template?.addons.length && actor.scopes && !actor.scopes.includes('databases:write')) {
      return 'Token is missing the "databases:write" scope'
    }
    return denyCustomer(input, actor)
  },
  idempotent: false,
  maxAttempts: 1,
  timeoutMs: ADDON_TIMEOUT_MS * 3,
  async run(
    input: { templateId: string; name: string; serverId: string; customerId?: string },
    ctx
  ) {
    const template = findTemplate(input.templateId)
    if (!template) throw new Error('Unknown template')
    const source = sourceOf(template)
    const { project, server } = await createProject(
      {
        name: input.name,
        repoUrl: source.repoUrl,
        branch: source.branch,
        rootDir: source.rootDir || undefined,
        serverId: input.serverId,
        customerId: input.customerId,
      },
      ctx.actor.id
    )
    if (template.healthPath) {
      project.healthPath = template.healthPath
      await project.save()
    }

    // The same values in production and previews; secrets are fresh per project.
    for (const e of template.env) {
      const value = valueFor(e)
      for (const environment of ENVIRONMENTS) {
        const v = new EnvVar()
        v.merge({ projectId: project.id, environment, key: e.key })
        v.setValue(value)
        await v.save()
      }
    }

    const addons: { addonId: string; kind: string; name: string }[] = []
    for (const [i, a] of template.addons.entries()) {
      const { addon } = await createAddon(
        {
          name: `${input.name} ${a.kind}${i ? ` ${i + 1}` : ''}`.slice(0, 80),
          kind: a.kind,
          serverId: project.serverId,
          customerId: input.customerId,
        },
        { operationId: ctx.operationId, actorId: ctx.actor.id }
      )
      await linkAddon(addon, project, a.prefix ?? '')
      addons.push({ addonId: addon.id, kind: addon.kind, name: addon.name })
    }

    // The first build runs as the person who asked, as its own operation with its own log.
    const requester = ctx.actor.id ? await User.find(ctx.actor.id) : null
    let buildOperationId: string | null = null
    if (requester) {
      const { operation } = await engine.request(
        'project.build',
        { projectId: project.id },
        actorFromUser(requester, 'system')
      )
      buildOperationId = operation.id
    }
    return {
      projectId: project.id,
      slug: project.slug,
      server: server.name,
      template: template.id,
      source,
      addons,
      variables: template.env.map((e) => e.key),
      buildOperationId,
    }
  },
})
