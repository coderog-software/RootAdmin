import { DateTime } from 'luxon'
import Server from '#models/server'
import ServerJob from '#models/server_job'
import MetricSample from '#models/metric_sample'
import { type ContainerStat, history } from '#services/metrics'
import env from '#start/env'
import { audit } from '#services/audit_log'
import { actorFrom } from '#services/actor'
import { describe, operations } from '#app/operations/index'
import { denyRequest } from '#app/operations/policy'
import { serverValidator } from '#validators/server'
import { agentBehind, runningVersion } from '#services/updates'
import { registryState } from '#services/fleet'
import type { Json } from '#app/operations/present'
import type { HttpContext } from '@adonisjs/core/http'

const parse = (s: string | null) => (s ? (JSON.parse(s) as Record<string, Json>) : null)

function present(s: Server) {
  const facts = parse(s.facts)
  return {
    id: s.id,
    name: s.name,
    status: s.status,
    hostname: s.hostname,
    os: s.os,
    arch: s.arch,
    kernel: s.kernel,
    agentVersion: s.agentVersion,
    remoteIp: s.remoteIp,
    mtls: Boolean(s.agentCertPin),
    // Docker is optional (M19): container work only runs where it is on.
    docker: facts?.docker === true,
    dockerInstall: facts?.dockerInstall === true,
    native: facts?.native === true,
    agentUpdate: facts?.agentUpdate === true,
    panelHost: facts?.panelHost === true,
    // Older than this panel: it should be updated.
    agentBehind: agentBehind(s.agentVersion),
    meshIp: s.meshJoinedAt ? s.meshIp : null,
    meshEndpoint: s.meshJoinedAt ? s.meshEndpoint : null,
    metrics: parse(s.metrics),
    lastSeenAt: s.lastSeenAt?.toISO() ?? null,
    enrolledAt: s.enrolledAt?.toISO() ?? null,
    enrollExpiresAt: s.enrollExpiresAt?.toISO() ?? null,
    createdAt: s.createdAt.toISO()!,
  }
}

/** Servers running the RootAdmin agent (M4). */
export default class ServersController {
  async index({ inertia, auth }: HttpContext) {
    const servers = await Server.query().orderBy('name')
    const registry = await registryState()
    return inertia.render('servers/index', {
      servers: servers.map(present),
      canManage: auth.getUserOrFail().can('admin'),
      // The WireGuard mesh and private registry (M16).
      registry: registry?.host ? { host: registry.host, serverId: registry.serverId } : null,
    })
  }

  async show(ctx: HttpContext) {
    const { inertia, params, auth } = ctx
    const server = await Server.findOrFail(params.id)
    const jobs = await ServerJob.query()
      .where('server_id', server.id)
      .orderBy('created_at', 'desc')
      .limit(20)
    const actor = actorFrom(ctx)
    const range = [1, 24, 168].includes(Number(ctx.request.qs().hours))
      ? Number(ctx.request.qs().hours)
      : 24
    const latest = await MetricSample.query()
      .where('server_id', server.id)
      .whereNotNull('containers')
      .orderBy('at', 'desc')
      .first()
    return inertia.render('servers/show', {
      server: present(server),
      range,
      history: await history(server.id, range),
      containers: latest?.containers ? (JSON.parse(latest.containers) as ContainerStat[]) : [],
      jobs: jobs.map((j) => ({
        id: j.id,
        kind: j.kind,
        status: j.status,
        operationId: j.operationId,
        error: j.error,
        createdAt: j.createdAt.toISO()!,
        finishedAt: j.finishedAt?.toISO() ?? null,
      })),
      catalog: operations
        .all()
        .filter((d) => d.name.startsWith('server.') && denyRequest(d, actor) === null)
        .map(describe),
      canManage: auth.getUserOrFail().can('admin'),
      appUrl: env.get('APP_URL'),
      panelVersion: runningVersion(),
    })
  }

  async store(ctx: HttpContext) {
    const { request, response, session, auth } = ctx
    const { name } = await request.validateUsing(serverValidator)
    const server = new Server()
    server.merge({ name, createdById: auth.getUserOrFail().id })
    const code = server.issueEnrollCode()
    await server.save()
    await audit(ctx, 'server.created', { target: `server:${server.id}`, meta: { name } })
    session.flash('enrollCode', code)
    return response.redirect().toRoute('servers.show', { id: server.id })
  }

  /** New enrollment code. Also revokes the current agent credential (re-install). */
  async reenroll(ctx: HttpContext) {
    const { params, response, session } = ctx
    const server = await Server.findOrFail(params.id)
    const code = server.issueEnrollCode()
    server.merge({ tokenHash: null, enrolledAt: null, disabledAt: null })
    await server.save()
    await audit(ctx, 'server.enroll_code_issued', { target: `server:${server.id}` })
    session.flash('enrollCode', code)
    return response.redirect().back()
  }

  /** Disconnect the agent: its credential stops working at once. */
  async disable(ctx: HttpContext) {
    const { params, response, session } = ctx
    const server = await Server.findOrFail(params.id)
    server.merge({ tokenHash: null, enrollCodeHash: null, disabledAt: DateTime.now() })
    await server.save()
    await audit(ctx, 'server.disabled', { target: `server:${server.id}` })
    session.flash('success', `${server.name} disconnected. Its agent credential no longer works.`)
    return response.redirect().back()
  }

  async destroy(ctx: HttpContext) {
    const { params, response, session } = ctx
    const server = await Server.findOrFail(params.id)
    await server.delete()
    await audit(ctx, 'server.deleted', {
      target: `server:${server.id}`,
      meta: { name: server.name },
    })
    session.flash('success', `${server.name} removed`)
    return response.redirect().toRoute('servers.index')
  }
}
