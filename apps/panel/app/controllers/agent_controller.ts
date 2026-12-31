import { DateTime } from 'luxon'
import Server from '#models/server'
import { ServerJobs } from '#services/server_jobs'
import { AuditLog } from '#services/audit_log'
import {
  enrollValidator,
  heartbeatValidator,
  jobResultValidator,
  mtlsValidator,
  trafficValidator,
  wakeValidator,
  mailPausedValidator,
} from '#validators/agent'
import { mailboxPaused } from '#services/mail'
import { requestWake } from '#services/sleep'
import { mtlsOffer, parseClientCert } from '#services/agent_tls'
import { ingest } from '#services/traffic'
import { recordSample } from '#services/metrics'
import type { HttpContext } from '@adonisjs/core/http'
import type { Actor } from '#services/actor'

const LONG_POLL_MS = 25_000
const HEARTBEAT_SECONDS = 30

const serverActor = (s: Server, ip: string): Actor => ({
  id: null,
  kind: 'system',
  name: `agent:${s.name}`,
  role: 'none',
  via: 'system',
  ip,
})

type Facts = {
  hostname?: string
  os?: string
  arch?: string
  kernel?: string
  agentVersion?: string
}

function applyFacts(server: Server, facts: Facts | undefined, ip: string) {
  if (facts) {
    server.merge({
      hostname: facts.hostname ?? server.hostname,
      os: facts.os ?? server.os,
      arch: facts.arch ?? server.arch,
      kernel: facts.kernel ?? server.kernel,
      agentVersion: facts.agentVersion ?? server.agentVersion,
      facts: JSON.stringify(facts),
    })
  }
  server.remoteIp = ip
  server.lastSeenAt = DateTime.now()
}

/**
 * The API the Go agent talks to. Agents only ever dial out to these
 * endpoints; RootAdmin never connects into a server.
 */
const MAX_LOG_CHUNK = 64 * 1024

export default class AgentController {
  /** POST /agent/v1/enroll: trade a one-time code for a long-lived agent credential. */
  async enroll({ request, response }: HttpContext) {
    const { code, facts, clientCert } = await request.validateUsing(enrollValidator)
    const server = await Server.findByEnrollCode(code)
    if (!server) return response.unauthorized({ error: 'Enrollment code is invalid or expired' })
    const offer = await mtlsOffer()
    let cert = null
    if (offer && clientCert) {
      try {
        cert = parseClientCert(clientCert)
      } catch (error) {
        return response.unprocessableEntity({ error: (error as Error).message })
      }
    }

    const token = server.issueAgentToken()
    server.enrollCodeHash = null
    server.enrollExpiresAt = null
    server.enrolledAt = DateTime.now()
    // A new enrollment replaces the old identity, certificate included.
    server.agentCertPin = cert?.pin ?? null
    server.agentCertExpiresAt = cert ? DateTime.fromJSDate(cert.expiresAt) : null
    applyFacts(server, facts, request.ip())
    await server.save()
    await AuditLog.record({
      actor: serverActor(server, request.ip()),
      action: 'server.enrolled',
      outcome: 'success',
      target: `server:${server.id}`,
      meta: { hostname: server.hostname, agentVersion: server.agentVersion, mtls: Boolean(cert) },
    })
    return {
      serverId: server.id,
      name: server.name,
      token,
      heartbeatSeconds: HEARTBEAT_SECONDS,
      // Only offered when the agent sent a certificate that is now pinned.
      ...(cert ? { mtls: offer } : {}),
    }
  }

  /**
   * POST /agent/v1/mtls: pin (or renew) this server's client certificate.
   * The first time it may come over the bearer credential alone; after that
   * only over mutual TLS with the current certificate (the middleware checks).
   */
  async mtls({ request, response, server }: HttpContext) {
    const offer = await mtlsOffer()
    if (!offer) return response.notFound({ error: 'Mutual TLS is not turned on in this panel' })
    const { clientCert } = await request.validateUsing(mtlsValidator)
    let cert
    try {
      cert = parseClientCert(clientCert)
    } catch (error) {
      return response.unprocessableEntity({ error: (error as Error).message })
    }
    const first = !server!.agentCertPin
    server!.agentCertPin = cert.pin
    server!.agentCertExpiresAt = DateTime.fromJSDate(cert.expiresAt)
    await server!.save()
    await AuditLog.record({
      actor: serverActor(server!, request.ip()),
      action: first ? 'server.agent_cert_pinned' : 'server.agent_cert_renewed',
      outcome: 'success',
      target: `server:${server!.id}`,
      meta: { expiresAt: cert.expiresAt.toISOString() },
    })
    return { mtls: offer }
  }

  /** POST /agent/v1/heartbeat: facts and metrics in, settings out. */
  async heartbeat({ request, server }: HttpContext) {
    const { facts, metrics } = await request.validateUsing(heartbeatValidator)
    applyFacts(server!, facts, request.ip())
    // The latest sample stays on the server row; containers go to history only.
    if (metrics) server!.metrics = JSON.stringify({ ...metrics, containers: undefined })
    await server!.save()
    if (metrics) await recordSample(server!, metrics)
    // Tells token-only agents that they can (and should) switch to mutual TLS.
    const offer = await mtlsOffer()
    return { heartbeatSeconds: HEARTBEAT_SECONDS, ...(offer ? { mtls: offer } : {}) }
  }

  /** POST /agent/v1/traffic: per-minute request stats from the edge's access log. */
  async traffic({ request, server }: HttpContext) {
    const { buckets } = await request.validateUsing(trafficValidator)
    return { stored: await ingest(server!, buckets) }
  }

  /** GET /agent/v1/jobs: long-poll for work, up to 25 seconds. */
  async jobs({ server, response }: HttpContext) {
    const gone = new AbortController()
    // ServerResponse 'close' fires if the agent disconnects before we answer.
    response.response.once('close', () => gone.abort())
    await ServerJobs.waitForWork(server!, LONG_POLL_MS, gone.signal)
    // Never hand jobs to a connection that has already gone away.
    return { jobs: gone.signal.aborted ? [] : await ServerJobs.claim(server!) }
  }

  /** POST /agent/v1/wake: a sleeping project on this server got a request (M16). */
  async wake({ request, server }: HttpContext) {
    const { host } = await request.validateUsing(wakeValidator)
    return requestWake(server!, host)
  }

  /** POST /agent/v1/mail: the agent paused a mailbox that sent too much (M21). */
  async mail({ request, server }: HttpContext) {
    const { mailbox, ...pause } = await request.validateUsing(mailPausedValidator)
    await mailboxPaused(server!, mailbox, pause)
    return { ok: true }
  }

  /** POST /agent/v1/jobs/:id: the agent's answer for one job. */
  async result({ params, request, response, server }: HttpContext) {
    const { ok, output, error } = await request.validateUsing(jobResultValidator)
    const accepted = await ServerJobs.complete(server!, params.id, ok, output, error)
    if (!accepted) return response.notFound({ error: 'No such job for this server' })
    return { ok: true }
  }

  /** POST /agent/v1/jobs/:id/log: live output while a job runs. */
  async log({ params, request, response, server }: HttpContext) {
    // Parse the raw body: the body parser trims strings, and log output must
    // keep its whitespace and newlines.
    let text: unknown
    try {
      text = (JSON.parse(request.raw() ?? '') as { text?: unknown }).text
    } catch {
      text = undefined
    }
    if (typeof text !== 'string' || text.length > MAX_LOG_CHUNK) {
      return response.unprocessableEntity({ error: 'text must be a string up to 64 KiB' })
    }
    const accepted = await ServerJobs.appendLog(server!, params.id, text)
    if (!accepted) return response.notFound({ error: 'No running job with that id' })
    return { ok: true }
  }
}
