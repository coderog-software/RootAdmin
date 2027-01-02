import Addon from '#models/addon'
import AddonLink from '#models/addon_link'
import Build from '#models/build'
import CronJob from '#models/cron_job'
import Customer from '#models/customer'
import Deployment from '#models/deployment'
import EnvVar from '#models/env_var'
import Operation from '#models/operation'
import Package from '#models/package'
import Process from '#models/process'
import Project from '#models/project'
import Secret from '#models/secret'
import DomainClaim from '#models/domain_claim'
import db from '@adonisjs/lucid/services/db'
import { LIMITS, overLimits, usageOf } from '#services/customer_limits'
import { buildLog } from '#services/builds'
import { replicasOf } from '#services/deploys'
import { readFromServer } from '#services/server_jobs'
import { audit } from '#services/audit_log'
import type { HttpContext } from '@adonisjs/core/http'

const LOG_CHUNK = 256 * 1024
const LOG_TAIL = 500

/**
 * The hosting customer's portal (M17 part 2). Every query is scoped to the
 * signed-in person's customer; anything else is "not found", never "forbidden",
 * so ids cannot be probed. Changes go through operations, which check again.
 */
export default class PortalController {
  #customerId(ctx: HttpContext) {
    const id = ctx.auth.getUserOrFail().customerId
    if (!id) throw new Error('Not a customer account') // the gate sends staff away first
    return id
  }

  /**
   * A project the signed-in person may see: their customer's, or for a
   * reseller's person (M17 part 3), any of the reseller's customers'.
   */
  async #ownProject(ctx: HttpContext, projectId: string) {
    const user = ctx.auth.getUserOrFail()
    const query = Project.query().where('id', projectId)
    if (user.resellerId) {
      query.whereIn(
        'customer_id',
        db.from('customers').where('reseller_id', user.resellerId).select('id')
      )
    } else {
      query.where('customer_id', this.#customerId(ctx))
    }
    return query.firstOrFail()
  }

  async index(ctx: HttpContext) {
    const customer = await Customer.findOrFail(this.#customerId(ctx))
    const pkg = await Package.findOrFail(customer.packageId)
    const usage = await usageOf(customer, pkg)
    const projects = await Project.query().where('customer_id', customer.id).orderBy('name')
    const live = projects.length
      ? await Deployment.query()
          .whereIn(
            'project_id',
            projects.map((p) => p.id)
          )
          .where('environment', 'production')
          .where('status', 'active')
      : []
    const addons = await Addon.query().where('customer_id', customer.id).orderBy('name')
    return ctx.inertia.render('portal/index', {
      customer: {
        name: customer.name,
        status: customer.status,
        suspendReason: customer.suspendReason,
        package: pkg.name,
      },
      usage: LIMITS.map((l) => ({
        label: l.label,
        used: usage[l.key],
        max: pkg[l.column] === null ? null : Number(pkg[l.column]),
      })),
      overLimits: overLimits(pkg, usage).map((o) => o.text),
      projects: projects.map((p) => {
        const d = live.find((x) => x.projectId === p.id)
        return {
          id: p.id,
          name: p.name,
          domain: p.productionDomain,
          live: d ? { number: d.number, sleeping: d.sleepingAt !== null } : null,
        }
      }),
      addons: addons.map((a) => ({ id: a.id, name: a.name, kind: a.kind, status: a.status })),
    })
  }

  async project(ctx: HttpContext) {
    const p = await this.#ownProject(ctx, ctx.params.id)
    const customerId = p.customerId!
    const customer = await Customer.findOrFail(customerId)
    const reseller = ctx.auth.getUserOrFail().resellerId
    const claims = reseller
      ? await DomainClaim.query()
          .where('reseller_id', reseller)
          .whereNotNull('verified_at')
          .orderBy('hostname')
      : []
    const [deployments, builds, vars, processes, crons, links, addons, secrets] = await Promise.all(
      [
        Deployment.query().where('project_id', p.id).orderBy('number', 'desc').limit(15),
        Build.query().where('project_id', p.id).orderBy('number', 'desc').limit(10),
        EnvVar.query().where('project_id', p.id).orderBy('key'),
        Process.query().where('project_id', p.id).orderBy('name'),
        CronJob.query().where('project_id', p.id).orderBy('name'),
        AddonLink.query().where('project_id', p.id),
        Addon.query().where('customer_id', customerId).orderBy('name'),
        Secret.query().where('project_id', p.id).orderBy('name'),
      ]
    )
    return ctx.inertia.render('portal/project', {
      // A reseller's people see the same page, with domains and delete (M17 part 3).
      area: reseller ? ('reseller' as const) : ('customer' as const),
      customer: { id: customer.id, name: customer.name },
      domains: claims.map((c) => c.hostname),
      suspended: customer.status === 'suspended',
      project: {
        id: p.id,
        name: p.name,
        branch: p.branch,
        productionDomain: p.productionDomain,
        previewDomain: p.previewDomain,
        replicas: p.replicas,
        memoryMb: p.memoryMb,
        cpus: p.cpus === null ? null : Number(p.cpus),
        autoDeploy: p.autoDeploy,
        healthPath: p.healthPath,
        containerPort: p.containerPort,
        sleepAfterMinutes: p.sleepAfterMinutes,
      },
      deployments: deployments.map((d) => ({
        id: d.id,
        number: d.number,
        environment: d.environment,
        branch: d.branch,
        hostname: d.hostname,
        status: d.status,
        sleeping: d.sleepingAt !== null,
        error: d.error,
        copies: replicasOf(d).length,
        createdAt: d.createdAt.toISO(),
      })),
      builds: builds.map((b) => ({
        id: b.id,
        number: b.number,
        status: b.status,
        branch: b.branch,
        commit: b.commitSha?.slice(0, 12) ?? null,
        message: b.commitMessage,
        createdAt: b.createdAt.toISO(),
      })),
      // Names only: values are write-only, as everywhere.
      env: vars.map((v) => ({ key: v.key, environment: v.environment })),
      processes: processes.map((x) => ({ name: x.name, command: x.argv.join(' ') })),
      crons: crons.map((c) => ({
        id: c.id,
        name: c.name,
        schedule: c.schedule,
        command: c.argv.join(' '),
        enabled: c.enabled,
        lastStatus: c.lastStatus,
      })),
      links: links.map((l) => ({
        addonId: l.addonId,
        name: addons.find((a) => a.id === l.addonId)?.name ?? 'Add-on',
        prefix: l.prefix,
      })),
      addons: addons.map((a) => ({ id: a.id, name: a.name, kind: a.kind })),
      secrets: secrets.map((s) => s.name),
    })
  }

  /** GET /portal/builds/:id/log?offset=n: a build log of one of the customer's projects. */
  async buildLog(ctx: HttpContext) {
    const build = await Build.findOrFail(ctx.params.id)
    await this.#ownProject(ctx, build.projectId)
    const log = await buildLog(build)
    const from = Math.max(0, Math.min(Number(ctx.request.input('offset', 0)) || 0, log.length))
    const text = log.slice(from, from + LOG_CHUNK)
    return {
      status: build.status,
      text,
      offset: from + text.length,
      done: build.status !== 'running' && from + text.length >= log.length,
    }
  }

  /** GET /portal/deployments/:id/logs: the last lines of a deployment's first copy. */
  async logs(ctx: HttpContext) {
    const d = await Deployment.findOrFail(ctx.params.id)
    await this.#ownProject(ctx, d.projectId)
    const r = replicasOf(d)[0]
    const container = r?.name ?? d.container
    await audit(ctx, 'logs.viewed', { target: `deployment:${d.id}`, meta: { container } })
    try {
      const raw = await readFromServer(r?.serverId ?? d.serverId, 'container.logs', {
        name: container,
        tail: LOG_TAIL,
      })
      return { text: await Secret.maskFor(d.projectId, raw), fetchedAt: new Date().toISOString() }
    } catch {
      // No server details for customers.
      return ctx.response.status(502).send({ error: 'Logs are not available right now' })
    }
  }

  /** An operation this person requested. */
  async operation(ctx: HttpContext) {
    const op = await Operation.query()
      .where('id', ctx.params.id)
      .where('actor_id', ctx.auth.getUserOrFail().id)
      .firstOrFail()
    const input = JSON.parse(op.input) as Record<string, unknown>
    return ctx.inertia.render('portal/operation', {
      operation: {
        id: op.id,
        name: op.name,
        status: op.status,
        error: op.error,
        createdAt: op.createdAt.toISO(),
        finishedAt: op.finishedAt?.toISO() ?? null,
        projectId: typeof input.projectId === 'string' ? input.projectId : null,
      },
    })
  }
}
