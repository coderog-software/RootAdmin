import vine from '@vinejs/vine'
import { DateTime } from 'luxon'
import { rm } from 'node:fs/promises'
import Build from '#models/build'
import CpanelImport from '#models/cpanel_import'
import EnvVar from '#models/env_var'
import Project from '#models/project'
import User from '#models/user'
import { defineOperation } from '#app/operations/registry'
import { hasRole } from '#app/access'
import { denyCustomer } from '#app/operations/policy'
import { RUNTIME_APPS } from '#app/catalogue/templates'
import type { BackupSummary } from '#services/cpanel_backup'
import { ENVIRONMENTS, appVolumes } from '#services/deploys'
import { createAddon, createProject, linkAddon } from '#services/project_setup'
import { runOnServer } from '#services/server_jobs'
import engine from '#services/operation_engine'
import { actorFromUser, type Actor } from '#services/actor'

/**
 * cPanel import (M18). Each chosen site of an uploaded backup becomes a
 * project running the php-apache runtime: the agent copies the site's
 * document root into the project's data volume and loads its MySQL dump
 * into a new MariaDB add-on, then the project deploys. WordPress sites get
 * their wp-config.php pointed at the add-on through WORDPRESS_DB_* variables.
 */

const SITE_TIMEOUT_MS = 6 * 60 * 60 * 1000
const RUNTIME = RUNTIME_APPS['php-apache']

type SiteInput = { docRoot: string; name: string; domain?: string; database?: string }

/** Connection details for any PHP app, plus WordPress's own names. */
function dbVariables(wordpress: boolean) {
  const vars: [string, string][] = [
    ['DB_HOST', '${link:DATABASE_URL:host}'],
    ['DB_PORT', '${link:DATABASE_URL:port}'],
    ['DB_NAME', '${link:DATABASE_URL:database}'],
    ['DB_USER', '${link:DATABASE_URL:user}'],
    ['DB_PASSWORD', '${link:DATABASE_URL:password}'],
  ]
  if (wordpress) {
    vars.push(
      ['WORDPRESS_DB_HOST', '${link:DATABASE_URL:hostport}'],
      ['WORDPRESS_DB_NAME', '${link:DATABASE_URL:database}'],
      ['WORDPRESS_DB_USER', '${link:DATABASE_URL:user}'],
      ['WORDPRESS_DB_PASSWORD', '${link:DATABASE_URL:password}']
    )
  }
  return vars
}

defineOperation({
  name: 'cpanel.import',
  version: 1,
  title: 'Import sites from a cPanel backup',
  description:
    'Creates a project for each chosen site of an uploaded cPanel backup (upload it on the Import page or POST /imports/cpanel). Files go into a data volume served by PHP and Apache; a chosen MySQL dump is loaded into a new MariaDB add-on, and WordPress is pointed at it. Domains are attached only when asked: point their DNS at the server first.',
  scope: 'projects:write',
  minRole: 'member',
  risk: 'medium',
  input: vine.create({
    importId: vine.string().uuid(),
    serverId: vine.string().uuid(),
    customerId: vine.string().uuid().optional(),
    domains: vine.boolean().optional(),
    sites: vine
      .array(
        vine.object({
          docRoot: vine.string().trim().maxLength(500),
          name: vine.string().trim().minLength(2).maxLength(80),
          domain: vine.string().trim().toLowerCase().maxLength(253).optional(),
          database: vine.string().trim().maxLength(200).optional(),
        })
      )
      .minLength(1)
      .maxLength(20),
  }),
  fields: [
    { name: 'importId', label: 'Upload id', type: 'text', help: 'From POST /imports/cpanel' },
    { name: 'serverId', label: 'Server', type: 'server' },
    {
      name: 'sites',
      label: 'Sites (JSON)',
      type: 'json',
      help: 'e.g. [{"docRoot":"public_html","name":"Blog","domain":"example.com","database":"acme_wp.sql"}]',
    },
    {
      name: 'customerId',
      label: 'Hosting customer id',
      type: 'text',
      optional: true,
      help: "Counts against that customer's package (admins only).",
    },
    { name: 'domains', label: 'Attach their domains', type: 'boolean', optional: true },
  ],
  authorize(input: { customerId?: string; sites?: SiteInput[] }, actor: Actor) {
    const needsDb = (input.sites ?? []).some((s) => s.database)
    if (needsDb && actor.scopes && !actor.scopes.includes('databases:write')) {
      return 'Token is missing the "databases:write" scope'
    }
    return denyCustomer(input, actor)
  },
  idempotent: false,
  maxAttempts: 1,
  timeoutMs: SITE_TIMEOUT_MS * 2,
  async run(
    input: {
      importId: string
      serverId: string
      customerId?: string
      domains?: boolean
      sites: SiteInput[]
    },
    ctx
  ) {
    const upload = await CpanelImport.find(input.importId)
    if (!upload || upload.expiresAt < DateTime.now()) {
      throw new Error('That upload is gone (uploads are kept for 24 hours); upload it again')
    }
    if (upload.createdById !== ctx.actor.id && !hasRole(ctx.actor.role, 'admin')) {
      throw new Error('That upload belongs to someone else')
    }
    if (upload.status === 'importing') throw new Error('That upload is being imported already')
    if (upload.status === 'done') throw new Error('That upload was imported already')
    const summary = JSON.parse(upload.summary) as BackupSummary
    for (const s of input.sites) {
      if (!summary.sites.some((x) => x.docRoot === s.docRoot)) {
        throw new Error(`The backup has no site in ${s.docRoot}`)
      }
      if (s.database && !summary.databases.some((d) => d.dump === s.database)) {
        throw new Error(`The backup has no database dump ${s.database}`)
      }
    }
    upload.merge({ status: 'importing', serverId: input.serverId })
    await upload.save()

    const requester = ctx.actor.id ? await User.find(ctx.actor.id) : null
    const results = []
    for (const s of input.sites) {
      const site = summary.sites.find((x) => x.docRoot === s.docRoot)!
      try {
        const { project } = await createProject(
          {
            name: s.name,
            repoUrl: '',
            branch: 'main',
            serverId: input.serverId,
            customerId: input.customerId,
            app: { id: RUNTIME.id, containerPort: RUNTIME.containerPort },
          },
          ctx.actor.id
        )
        let addon = null
        if (s.database) {
          ;({ addon } = await createAddon(
            {
              name: `${s.name} database`.slice(0, 80),
              kind: 'mariadb',
              serverId: input.serverId,
              customerId: input.customerId,
            },
            { operationId: ctx.operationId, actorId: ctx.actor.id }
          ))
          await linkAddon(addon, project, '')
          for (const [key, value] of dbVariables(site.wordpress)) {
            for (const environment of ENVIRONMENTS) {
              const v = new EnvVar()
              v.merge({ projectId: project.id, environment, key })
              v.setValue(value)
              await v.save()
            }
          }
        }
        let domain: string | null = null
        const wanted = s.domain ?? site.domain
        if (input.domains && wanted && !wanted.endsWith('.invalid')) {
          const taken = await Project.query()
            .where('production_domain', wanted)
            .whereNot('id', project.id)
            .first()
          if (!taken) {
            domain = wanted
            project.productionDomain = domain
            await project.save()
          }
        }

        await runOnServer(
          input.serverId,
          'cpanel.site',
          {
            importId: upload.id,
            sha256: upload.sha256,
            size: Number(upload.size),
            docRoot: site.docRoot,
            volume: appVolumes(project)[0].name,
            ...(addon
              ? { database: { dump: s.database, addon: addon.container, kind: 'mariadb' } }
              : {}),
            wordpress: site.wordpress && !!addon,
          },
          ctx.operationId,
          SITE_TIMEOUT_MS
        )

        // A stand-in build, so deploys and rollbacks work as for any project.
        const build = await Build.create({
          projectId: project.id,
          number: 1,
          status: 'succeeded',
          trigger: 'import',
          branch: project.branch,
          framework: 'cpanel',
          image: `app:${RUNTIME.id}`,
          operationId: ctx.operationId,
          triggeredById: ctx.actor.id,
          startedAt: DateTime.now(),
          finishedAt: DateTime.now(),
        })
        let deployOperationId: string | null = null
        if (requester) {
          const { operation } = await engine.request(
            'project.deploy',
            { projectId: project.id, buildId: build.id, environment: 'production' },
            actorFromUser(requester, 'system')
          )
          deployOperationId = operation.id
        }
        results.push({
          docRoot: s.docRoot,
          imported: true,
          projectId: project.id,
          slug: project.slug,
          wordpress: site.wordpress,
          addonId: addon?.id ?? null,
          domain,
          deployOperationId,
        })
      } catch (error) {
        results.push({ docRoot: s.docRoot, imported: false, error: (error as Error).message })
      }
    }

    const failed = results.filter((r) => !r.imported).length
    // A fully imported backup is deleted at once; otherwise it stays for a retry.
    upload.status = failed ? 'failed' : 'done'
    upload.serverId = failed ? upload.serverId : null
    await upload.save()
    if (!failed) await rm(upload.archivePath, { force: true })
    return { imported: results.length - failed, failed, sites: results }
  },
})
