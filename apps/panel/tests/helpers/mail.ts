import { setTimeout as sleep } from 'node:timers/promises'
import { DateTime } from 'luxon'
import User from '#models/user'
import Server from '#models/server'
import MailDomain from '#models/mail_domain'
import MailServer from '#models/mail_server'
import engine from '#services/operation_engine'
import { actorFromUser } from '#services/actor'
import { ServerJobs } from '#services/server_jobs'
import { PASSWORD, signIn } from '#tests/helpers/session'

export type AgentJob = { id: string; kind: string; args: any }

export const IP = '203.0.113.9'
export const KEY = 'MIIBIjANBgkqh'

let n = 0
export async function world() {
  const server = new Server()
  server.merge({
    name: `mail-${++n}`,
    enrolledAt: DateTime.now(),
    lastSeenAt: DateTime.now(),
    remoteIp: IP,
    facts: JSON.stringify({ mailLatest: '1.4.0' }),
  })
  await server.save()
  const admin = await User.create({
    email: `mail${n}@example.com`,
    password: PASSWORD,
    role: 'admin',
    kind: 'human',
  })
  return { server, admin }
}
export type World = Awaited<ReturnType<typeof world>>

export const answers: Record<string, (args: any) => unknown> = {
  'mail.install': () => ({ installed: true }),
  'mail.status': () => ({
    installed: true,
    running: true,
    version: '1.4.0',
    latest: '1.4.0',
    queued: 0,
    port25: 'open',
    certificate: 'none',
  }),
  'mail.apply': (a) => ({
    dkim: KEY,
    usage: Object.fromEntries(a.mailboxes.map((b: any) => [b.id, 1048576])),
    changed: 1,
  }),
  'mail.remove': () => ({ removed: true }),
  'mail.stop': () => ({ stopped: true }),
  'edge.apply': () => ({}),
}

/** Take jobs off the queue and answer them, as the agent would, while `work` runs. */
export async function withAgent(w: World, work: Promise<unknown>, fail?: string) {
  const jobs: AgentJob[] = []
  let busy = true
  const done = work.finally(() => (busy = false))
  while (busy) {
    for (const job of (await ServerJobs.claim(w.server)) as AgentJob[]) {
      jobs.push(job)
      if (fail === job.kind) await ServerJobs.complete(w.server, job.id, false, null, 'it broke')
      else await ServerJobs.complete(w.server, job.id, true, answers[job.kind]?.(job.args) ?? {})
    }
    await sleep(15)
  }
  await done
  return jobs
}

/** Run one operation as the admin. */
export async function run(w: World, name: string, input: Record<string, unknown>, fail?: string) {
  const { operation } = await engine.request(name, input, actorFromUser(w.admin, 'ui'))
  const jobs = await withAgent(w, engine.drain(), fail)
  await operation.refresh()
  return {
    operation,
    jobs,
    result: operation.result ? JSON.parse(operation.result) : null,
    error: operation.error,
  }
}
export const last = (jobs: AgentJob[], kind: string) => jobs.findLast((j) => j.kind === kind)?.args

/** A server with email and a domain that is on. */
export async function ready(hostname = 'mail.host.example', name = 'acme.example') {
  const w = await world()
  const mail = await MailServer.create({
    serverId: w.server.id,
    hostname,
    status: 'active',
  })
  const domain = await MailDomain.create({
    mailServerId: mail.id,
    name,
    status: 'active',
    dkim: KEY,
  })
  return { ...w, mail, domain }
}
/** Why it failed. */
export async function errorOf(work: ReturnType<typeof run>) {
  const { error } = await work
  return error ?? 'no error'
}

/** The Inertia page an admin gets. */
export async function page(w: World, path: string) {
  const headers = {
    'X-Inertia': 'true',
    'X-Requested-With': 'XMLHttpRequest',
    'Accept': 'text/html',
  }
  const request = await signIn(w.admin)
  const { body: probe } = await request('GET', '/email', undefined, headers)
  const res = await request('GET', path, undefined, {
    ...headers,
    'X-Inertia-Version': (probe && probe.version) || '',
  })
  return res.body
}
