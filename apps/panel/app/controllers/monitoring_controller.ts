import AlertChannel from '#models/alert_channel'
import AlertEvent from '#models/alert_event'
import AlertRule from '#models/alert_rule'
import Addon from '#models/addon'
import Deployment from '#models/deployment'
import { replicasOf } from '#services/deploys'
import Server from '#models/server'
import UptimeCheck from '#models/uptime_check'
import { actorFrom } from '#services/actor'
import { ALERT_EVENTS } from '#services/alerts'
import { audit } from '#services/audit_log'
import { readFromServer } from '#services/server_jobs'
import Secret from '#models/secret'
import { results, summary } from '#services/uptime'
import { describe, operations } from '#app/operations/index'
import { denyRequest } from '#app/operations/policy'
import { smtpConfig } from '#services/smtp'
import type { HttpContext } from '@adonisjs/core/http'

/** Lines of container output fetched per request. */
const LOG_TAIL = 500

/** Monitoring (M11): uptime checks, alert channels and rules, alert history. */
export default class MonitoringController {
  async index(ctx: HttpContext) {
    const actor = actorFrom(ctx)
    const isAdmin = ctx.auth.getUserOrFail().can('admin')
    const checks = await UptimeCheck.query().orderBy('name')
    const channels = await AlertChannel.query().orderBy('name')
    const rules = await AlertRule.query().orderBy('name')
    const servers = await Server.query().orderBy('name')
    const events = await AlertEvent.query().orderBy('at', 'desc').limit(30)
    const channelNames = new Map(channels.map((c) => [c.id, c.name]))
    const serverNames = new Map(servers.map((s) => [s.id, s.name]))
    return ctx.inertia.render('monitoring/index', {
      checks: await Promise.all(
        checks.map(async (c) => ({
          id: c.id,
          name: c.name,
          url: c.url,
          intervalSeconds: c.intervalSeconds,
          status: c.status,
          lastCheckedAt: c.lastCheckedAt?.toISO() ?? null,
          lastChangeAt: c.lastChangeAt?.toISO() ?? null,
          lastStatusCode: c.lastStatusCode,
          lastLatencyMs: c.lastLatencyMs,
          lastError: c.lastError,
          day: await summary(c.id, 24),
          week: await summary(c.id, 24 * 7),
          recent: await results(c.id, 24),
        }))
      ),
      emailReady: smtpConfig() !== null,
      channels: channels.map((c) => ({
        id: c.id,
        name: c.name,
        kind: c.kind,
        lastSentAt: c.lastSentAt?.toISO() ?? null,
        lastError: c.lastError,
        // Only admins see the HMAC key used to verify webhook calls.
        secret: isAdmin ? c.revealSecret() : null,
      })),
      rules: rules.map((r) => ({
        id: r.id,
        name: r.name,
        event: r.event,
        eventLabel: ALERT_EVENTS[r.event as keyof typeof ALERT_EVENTS]?.label ?? r.event,
        threshold: r.threshold,
        serverName: r.serverId ? (serverNames.get(r.serverId) ?? 'Unknown') : 'All servers',
        channelName: channelNames.get(r.channelId) ?? 'Unknown',
      })),
      events: events.map((e) => ({
        id: e.id,
        event: e.event,
        state: e.state,
        message: e.message,
        delivered: !!e.delivered,
        error: e.error,
        at: e.at.toISO()!,
      })),
      eventTypes: Object.entries(ALERT_EVENTS).map(([id, e]) => ({
        id,
        label: e.label,
        threshold: e.threshold,
      })),
      servers: servers.map((s) => ({ id: s.id, name: s.name })),
      catalog: operations
        .all()
        .filter(
          (d) =>
            (d.name.startsWith('monitor.') || d.name.startsWith('alert.')) &&
            denyRequest(d, actor) === null
        )
        .map(describe),
    })
  }

  /**
   * GET /logs/:kind/:id: the last lines a deployment's or add-on's container
   * printed. Members and up only, since logs can hold sensitive data.
   */
  async logs(ctx: HttpContext) {
    const { params, response, auth } = ctx
    if (!auth.getUserOrFail().can('member')) return response.forbidden({ error: 'Members only' })
    let serverId: string
    let container: string
    let projectId: string | null = null
    if (params.kind === 'deployment') {
      const d = await Deployment.findOrFail(params.id)
      serverId = d.serverId
      // Several copies (M16): ?replica=2 reads the second one.
      const n = Number(ctx.request.qs().replica ?? 1)
      const r = replicasOf(d)[Number.isInteger(n) ? n - 1 : 0]
      container = r?.name ?? d.container
      serverId = r?.serverId ?? d.serverId
      projectId = d.projectId
    } else if (params.kind === 'addon') {
      const a = await Addon.findOrFail(params.id)
      serverId = a.serverId
      container = a.container
    } else {
      return response.notFound({ error: 'Unknown log source' })
    }
    await audit(ctx, 'logs.viewed', { target: `${params.kind}:${params.id}`, meta: { container } })
    try {
      let text = await readFromServer(serverId, 'container.logs', {
        name: container,
        tail: LOG_TAIL,
      })
      // Apps sometimes print their config: hide vault values before they leave the panel.
      text = await Secret.maskFor(projectId, text)
      return { container, text, fetchedAt: new Date().toISOString() }
    } catch (error) {
      return response.status(502).send({ container, error: (error as Error).message })
    }
  }
}
