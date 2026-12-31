import { EventEmitter } from 'node:events'
import { setTimeout as sleep } from 'node:timers/promises'
import { DateTime } from 'luxon'
import db from '@adonisjs/lucid/services/db'
import encryption from '@adonisjs/core/services/encryption'
import Server from '#models/server'
import ServerJob from '#models/server_job'

/** Job kinds the agent understands. The agent keeps its own allow-list too. */
export const jobKinds = [
  'ping',
  'service.status',
  'service.restart',
  'edge.apply',
  'edge.status',
  'build.run',
  'container.run',
  'container.remove',
  'container.once',
  'container.logs',
  'addon.run',
  'addon.remove',
  'project.volumes.remove',
  'backup.create',
  'backup.restore',
  'backup.delete',
  'backup.test',
  'security.scan',
  'firewall.apply',
  'edge.bans',
  'mesh.init',
  'mesh.apply',
  'mesh.status',
  'fleet.key',
  'registry.trust',
  'registry.run',
  'image.push',
  'image.pull',
  'cpanel.site',
  'docker.install',
  'agent.update',
  'panel.update',
  'panel.channel',
  'mail.install',
  'mail.status',
  'mail.apply',
  'mail.remove',
  'mail.stop',
  'mail.queue',
  'mail.queue.set',
] as const
export type JobKind = (typeof jobKinds)[number]

const sql = (d: DateTime) => d.toSQL({ includeOffset: false })!
const MAX_RESULT = 32 * 1024
/** A build's answer carries its package list (M15), so it may be larger. */
const MAX_BUILD_RESULT = 1024 * 1024
/** Storage used by up to 1000 mailboxes (M21). */
const MAX_MAIL_RESULT = 128 * 1024
/** Live output kept per job. Older output is dropped from the front. */
export const MAX_LOG = 1024 * 1024

/**
 * Job arguments can carry secrets (a Git token for a build), so they are
 * encrypted at rest with APP_KEY and only decrypted when handed to the agent.
 */
const sealArgs = (args: Record<string, unknown>) => encryption.encrypt(args)
function openArgs(raw: string): unknown {
  if (raw.startsWith('{')) return JSON.parse(raw)
  return encryption.decrypt(raw) ?? {}
}

// Wakes long-polling agents in this process as soon as a job is queued.
const signals = new EventEmitter()
signals.setMaxListeners(0)

export const ServerJobs = {
  /** Queue a job for a server's agent. */
  async dispatch(
    server: Server,
    kind: JobKind,
    args: Record<string, unknown>,
    opts: { operationId?: string | null; timeoutMs: number }
  ) {
    const job = await ServerJob.create({
      serverId: server.id,
      operationId: opts.operationId ?? null,
      kind,
      args: sealArgs(args),
      status: 'pending',
      expiresAt: DateTime.now().plus({ milliseconds: opts.timeoutMs }),
    })
    signals.emit(server.id)
    return job
  },

  /**
   * Resolve when a job is queued for this server, or after `ms`. A slow
   * database check every 5 seconds covers jobs queued by another process.
   */
  async waitForWork(server: Server, ms: number, signal?: AbortSignal) {
    const deadline = Date.now() + ms
    while (Date.now() < deadline && !signal?.aborted) {
      if (await ServerJobs.hasPending(server)) return
      await new Promise<void>((resolve) => {
        const done = () => {
          clearTimeout(timer)
          signals.off(server.id, done)
          signal?.removeEventListener('abort', done)
          resolve()
        }
        const timer = setTimeout(done, Math.min(5000, Math.max(0, deadline - Date.now())))
        signals.once(server.id, done)
        signal?.addEventListener('abort', done, { once: true })
      })
    }
  },

  /** Wait until the agent reports back, or the job expires. */
  async wait(job: ServerJob, pollMs = 400): Promise<ServerJob> {
    for (;;) {
      await job.refresh()
      if (['succeeded', 'failed', 'expired'].includes(job.status)) return job
      if (job.expiresAt <= DateTime.now()) {
        await db
          .from('server_jobs')
          .where('id', job.id)
          .whereIn('status', ['pending', 'sent'])
          .update({ status: 'expired', finished_at: sql(DateTime.now()) })
        await job.refresh()
        return job
      }
      await sleep(pollMs)
    }
  },

  /** Hand pending jobs to the agent, marking them as sent. */
  async claim(server: Server, limit = 5) {
    const now = DateTime.now()
    const pending = await ServerJob.query()
      .where('server_id', server.id)
      .where('status', 'pending')
      .where('expires_at', '>', sql(now))
      .orderBy('created_at', 'asc')
      .limit(limit)
    const claimed: ServerJob[] = []
    for (const job of pending) {
      const changed = await db
        .from('server_jobs')
        .where('id', job.id)
        .where('status', 'pending')
        .update({ status: 'sent', sent_at: sql(now) })
      if (Number(Array.isArray(changed) ? changed[0] : changed) > 0) claimed.push(job)
    }
    return claimed.map((j) => ({ id: j.id, kind: j.kind, args: openArgs(j.args) }))
  },

  /** Record the agent's answer. Only the job's own server may answer, and only once. */
  async complete(server: Server, jobId: string, ok: boolean, output: unknown, error?: string) {
    let result = JSON.stringify(output ?? null)
    const job = await db.from('server_jobs').where('id', jobId).select('kind').first()
    const max =
      job?.kind === 'build.run'
        ? MAX_BUILD_RESULT
        : job?.kind === 'mail.apply' || job?.kind === 'mail.queue'
          ? MAX_MAIL_RESULT
          : MAX_RESULT
    if (result.length > max) result = JSON.stringify({ truncated: true })
    const changed = await db
      .from('server_jobs')
      .where('id', jobId)
      .where('server_id', server.id)
      .where('status', 'sent')
      .update({
        status: ok ? 'succeeded' : 'failed',
        result,
        error: ok ? null : (error ?? 'Failed').slice(0, 1000),
        finished_at: sql(DateTime.now()),
      })
    return Number(Array.isArray(changed) ? changed[0] : changed) > 0
  },

  /**
   * Append live output from the agent to a running job. Only the job's own
   * server may write, and only while the job is out with the agent.
   */
  async appendLog(server: Server, jobId: string, text: string) {
    const job = await ServerJob.query()
      .where('id', jobId)
      .where('server_id', server.id)
      .where('status', 'sent')
      .first()
    if (!job) return false
    let log = (job.log ?? '') + text
    if (log.length > MAX_LOG) log = '…\n' + log.slice(log.length - MAX_LOG)
    job.log = log
    await job.save()
    return true
  },

  /** Is there anything waiting for this server? Cheap check for long-polling. */
  async hasPending(server: Server) {
    const row = await db
      .from('server_jobs')
      .where('server_id', server.id)
      .where('status', 'pending')
      .where('expires_at', '>', sql(DateTime.now()))
      .select('id')
      .first()
    return !!row
  },
}

/**
 * Run a job on a server and return its output, for operation handlers.
 * Throws when the server is unavailable, the job fails or it times out.
 */
export async function runOnServer(
  serverId: string,
  kind: JobKind,
  args: Record<string, unknown>,
  operationId: string,
  timeoutMs = 45_000
) {
  const job = await runJob(serverId, kind, args, operationId, timeoutMs)
  return job.result ? JSON.parse(job.result) : null
}

/** Like runOnServer, for read-only jobs whose answer is their live output (logs). */
export async function readFromServer(
  serverId: string,
  kind: JobKind,
  args: Record<string, unknown>,
  timeoutMs = 30_000
) {
  const job = await runJob(serverId, kind, args, null, timeoutMs)
  return job.log ?? ''
}

async function runJob(
  serverId: string,
  kind: JobKind,
  args: Record<string, unknown>,
  operationId: string | null,
  timeoutMs: number
) {
  const server = await Server.find(serverId)
  if (!server) throw new Error('Server not found')
  if (server.status === 'disabled') throw new Error('Server is disabled')
  if (server.status === 'pending') throw new Error('Server agent is not enrolled yet')
  const job = await ServerJobs.wait(
    await ServerJobs.dispatch(server, kind, args, { operationId, timeoutMs })
  )
  if (job.status === 'expired') {
    throw new Error(
      `The agent on ${server.name} did not answer in ${Math.round(timeoutMs / 1000)}s`
    )
  }
  if (job.status === 'failed') throw new Error(job.error ?? 'The agent reported a failure')
  return job
}
