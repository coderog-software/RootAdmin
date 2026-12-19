import { randomBytes } from 'node:crypto'
import vine from '@vinejs/vine'
import { DateTime } from 'luxon'
import Build from '#models/build'
import EnvVar from '#models/env_var'
import User from '#models/user'
import vineHostname from '#app/operations/hostname'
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
 * The template catalogue (M18). A template is a project plus the add-ons,
 * links and variables it needs; deploying one does all of that, then asks
 * for the first build, which deploys to production. An app (part 2) has no
 * code: it gets a stand-in build naming the app, deployed straight away.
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
    'Creates a project from a catalogue template on a server, with its add-ons (linked) and variables (secrets generated fresh), then starts the first build, which deploys to production. Apps (WordPress, Ghost and so on) skip the build and deploy their image; their first visitor creates the admin account, so set a production domain and finish setup right away. Templates with add-ons also need the databases:write scope, like addon.create.',
  scope: 'projects:write',
  minRole: 'member',
  risk: 'medium',
  input: vine.create({
    templateId: vine.enum(TEMPLATE_IDS),
    name: vine.string().trim().minLength(2).maxLength(80),
    serverId: vine.string().uuid(),
    customerId: vine.string().uuid().optional(),
    productionDomain: vineHostname().optional(),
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
    {
      name: 'productionDomain',
      label: 'Production domain',
      type: 'text',
      optional: true,
      help: 'e.g. blog.example.com, pointed at the server',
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
    input: {
      templateId: string
      name: string
      serverId: string
      customerId?: string
      productionDomain?: string
    },
    ctx
  ) {
    const template = findTemplate(input.templateId)
    if (!template) throw new Error('Unknown template')
    const source = sourceOf(template)
    const { project, server } = await createProject(
      {
        name: input.name,
        repoUrl: source.repoUrl ?? '',
        branch: source.branch ?? 'main',
        rootDir: source.rootDir || undefined,
        serverId: input.serverId,
        customerId: input.customerId,
        app: template.app,
      },
      ctx.actor.id
    )
    project.merge({
      healthPath: template.healthPath ?? null,
      productionDomain: input.productionDomain ?? null,
    })
    await project.save()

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

    // The first build (or an app's deploy) runs as the person who asked, as
    // its own operation with its own log.
    const requester = ctx.actor.id ? await User.find(ctx.actor.id) : null
    let buildOperationId: string | null = null
    let deployOperationId: string | null = null
    if (template.app) {
      // Nothing to build: a stand-in build names the app, so deploys,
      // rollbacks and the project page work as for any other project.
      const build = await Build.create({
        projectId: project.id,
        number: 1,
        status: 'succeeded',
        trigger: 'catalogue',
        branch: project.branch,
        framework: 'app',
        image: `app:${template.app.id}`,
        operationId: ctx.operationId,
        triggeredById: ctx.actor.id,
        startedAt: DateTime.now(),
        finishedAt: DateTime.now(),
      })
      if (requester) {
        const { operation } = await engine.request(
          'project.deploy',
          { projectId: project.id, buildId: build.id, environment: 'production' },
          actorFromUser(requester, 'system')
        )
        deployOperationId = operation.id
      }
    } else if (requester) {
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
      app: template.app?.id ?? null,
      productionDomain: project.productionDomain,
      buildOperationId,
      deployOperationId,
    }
  },
})
