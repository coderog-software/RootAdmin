import { DateTime } from 'luxon'
import Server from '#models/server'
import MailAlias from '#models/mail_alias'
import Mailbox from '#models/mailbox'
import MailDomain from '#models/mail_domain'
import MailServer from '#models/mail_server'
import { emit } from '#services/alerts'
import { mailSettings } from '#services/mail_settings'
import { runOnServer } from '#services/server_jobs'
import {
  checkDomainDns,
  checkHostDns,
  dnsRecords,
  publicAddress,
  type DomainChecks,
  type HostChecks,
} from '#services/mail_dns'

/**
 * Email hosting (M21). The database holds what should exist. Every change is
 * saved first and then sent to the server as the whole domain, so a change the
 * server missed is made up for by the next one, or by a check.
 */

/** Before the @: letters, digits, dots, dashes and underscores. */
export const LOCAL_PART = /^(?!.*\.\.)[a-z0-9](?:[a-z0-9._-]{0,62}[a-z0-9])?$/
/** Deleted mailboxes are kept this long. */
export const KEEP_DAYS = 14
export const MAX_MAILBOXES = 1000

export type EngineStatus = {
  installed: boolean
  running: boolean
  version?: string
  /** Version of the web client, when it is on. */
  webmail?: string
  latest: string
  queued: number
  port25?: 'open' | 'blocked'
  certificate?: 'ok' | 'none'
  notAfter?: string
}
export type ServerChecks = {
  engine: EngineStatus | null
  dns: HostChecks
  checkedAt: string
}

export const parseChecks = <T>(raw: string | null) => (raw ? (JSON.parse(raw) as T) : null)
const message = (error: unknown) => String((error as Error).message).slice(0, 1000)

/** Changes to one domain go one after the other, so the last one sent is the newest. */
const queues = new Map<string, Promise<unknown>>()
function inOrder<T>(key: string, work: () => Promise<T>): Promise<T> {
  const next = (queues.get(key) ?? Promise.resolve()).then(work, work)
  const settled = next.catch(() => {})
  queues.set(key, settled)
  void settled.then(() => {
    if (queues.get(key) === settled) queues.delete(key)
  })
  return next
}

export async function findDomain(name: string) {
  const domain = await MailDomain.findBy('name', name)
  if (!domain) throw new Error(`${name} is not a mail domain here; add it first`)
  return domain
}

export async function serverOf(domain: MailDomain) {
  const mail = await MailServer.findOrFail(domain.mailServerId)
  if (mail.status === 'off') throw new Error('Email is turned off on this server')
  return mail
}

/** An address as its parts, or an error people understand. */
export function splitAddress(address: string) {
  const [local, domain, extra] = address.trim().toLowerCase().split('@')
  if (!domain || extra !== undefined || !LOCAL_PART.test(local)) {
    throw new Error(`"${address}" is not an address this server can host`)
  }
  return { local, domain }
}

/** The mailbox with this address, unless it was deleted. */
export async function findMailbox(address: string) {
  const { local, domain } = splitAddress(address)
  const d = await findDomain(domain)
  const box = await Mailbox.query()
    .where('mail_domain_id', d.id)
    .where('name', local)
    .whereNot('status', 'deleted')
    .first()
  if (!box) throw new Error(`There is no mailbox ${local}@${domain}`)
  return { domain: d, box }
}

/** Is the address free for a new mailbox or alias? */
export async function assertFree(domain: MailDomain, local: string) {
  const box = await Mailbox.query()
    .where('mail_domain_id', domain.id)
    .where('engine_name', local)
    .first()
  const alias = await MailAlias.query()
    .where('mail_domain_id', domain.id)
    .where('name', local)
    .first()
  if (box) throw new Error(`${local}@${domain.name} already exists`)
  if (alias) throw new Error(`${local}@${domain.name} is an alias; remove it first`)
}

export type Pause = { reason: 'limit' | 'bounces'; sent: number; failed: number; at: string }
type ApplyResult = {
  dkim: string
  usage: Record<string, number>
  changed: number
  /** Mailboxes the agent holds paused, by id. */
  paused?: Record<string, Pause>
}

/**
 * Bring the server in line with the database for one domain. `password` is
 * the hash of a mailbox's new password. `purge` deletes mailboxes for good.
 * `resume` lets a paused mailbox work again.
 */
export function applyDomain(
  domain: MailDomain,
  operationId: string,
  opts: { password?: { mailboxId: string; hash: string }; purge?: string[]; resume?: string[] } = {}
) {
  return inOrder(domain.id, async () => {
    await domain.refresh()
    const mail = await serverOf(domain)
    const boxes = await Mailbox.query().where('mail_domain_id', domain.id).orderBy('name')
    const aliases = await MailAlias.query().where('mail_domain_id', domain.id).orderBy('name')
    const purge = new Set(opts.purge ?? [])
    // A mailbox the server never got can only be made with a password.
    const sent = boxes.filter(
      (b) => !purge.has(b.id) && (Boolean(b.onServer) || b.id === opts.password?.mailboxId)
    )
    const catchAll = sent.find((b) => b.id === domain.catchAllId && b.status !== 'deleted')
    try {
      const out = (await runOnServer(
        mail.serverId,
        'mail.apply',
        {
          name: domain.name,
          enabled: domain.status === 'active',
          ...(catchAll ? { catch_all: catchAll.engineName } : {}),
          mailboxes: sent.map((b) => ({
            id: b.id,
            name: b.engineName,
            ...(b.displayName ? { display_name: b.displayName } : {}),
            quota_mb: b.quotaMb ?? 0,
            enabled: b.status === 'active',
            ...(b.id === opts.password?.mailboxId ? { password_hash: opts.password.hash } : {}),
            aliases: aliases.filter((a) => a.mailboxId === b.id).map((a) => a.name),
            ...(b.forwardTo && b.status !== 'deleted'
              ? { forward: { to: b.forwardTo.split(' '), keep: Boolean(b.forwardKeep) } }
              : {}),
          })),
          ...(purge.size ? { remove: [...purge] } : {}),
          ...(opts.resume?.length ? { resume: opts.resume } : {}),
        },
        operationId,
        5 * 60_000
      )) as ApplyResult
      domain.merge({ dkim: out.dkim, lastError: null })
      await domain.save()
      for (const b of sent) {
        b.merge({ onServer: true, usedBytes: out.usage?.[b.id] ?? b.usedBytes })
        // The server paused it and the panel had not heard yet.
        const pause = out.paused?.[b.id]
        if (pause && b.status === 'active') markPaused(b, pause)
        await b.save()
      }
      if (purge.size) {
        await Mailbox.query()
          .where('mail_domain_id', domain.id)
          .whereIn('id', [...purge])
          .delete()
      }
      return out
    } catch (error) {
      domain.lastError = message(error)
      await domain.save()
      throw new Error(`Saved, but the mail server did not take it: ${message(error)}`)
    }
  })
}

function markPaused(box: Mailbox, { reason, sent, failed, at }: Pause) {
  box.merge({ status: 'paused', paused: JSON.stringify({ reason, sent, failed, at }) })
}

/** The agent paused a mailbox. It repeats this until the panel answers. */
export async function mailboxPaused(server: Server, id: string, pause: Pause) {
  const box = await Mailbox.find(id)
  const domain = box && (await MailDomain.find(box.mailDomainId))
  const mail = domain && (await MailServer.find(domain.mailServerId))
  // A server only speaks for its own mailboxes.
  if (mail?.serverId !== server.id || parseChecks<Pause>(box!.paused)?.at === pause.at) return
  if (box!.status === 'active') markPaused(box!, pause)
  else box!.paused = JSON.stringify(pause)
  await box!.save()
  const address = `${box!.name}@${domain!.name}`
  await emit(
    'mail.paused',
    `mailbox:${box!.id}`,
    server.id,
    `${address} is paused: ${
      pause.reason === 'limit'
        ? `it sent to ${pause.sent} receivers within an hour`
        : `it sent to ${pause.sent} receivers within an hour, and ${pause.failed} of them refused it`
    }. Someone may have its password. Set a new one before you turn it on again.`
  )
}

/** What waits to be delivered on a server, and what was refused. */
export type Queue = {
  total: number
  messages: {
    id: string
    from: string
    created: string
    next: string
    size: number
    to: { address: string; status: string; tries: number; detail?: string }[]
    more: number
  }[]
  failures: { at: string; from: string; to: string; detail: string }[]
  checkedAt: string
}

export async function readQueue(mail: MailServer, operationId: string): Promise<Queue> {
  const out = (await runOnServer(mail.serverId, 'mail.queue', {}, operationId, 75_000)) as Queue
  const queue = { ...out, checkedAt: DateTime.now().toISO()! }
  mail.queue = JSON.stringify(queue)
  await mail.save()
  return queue
}

/**
 * Look at a domain's DNS. A new domain starts working once its MX record
 * points here: until then the server would keep mail other people on it send
 * to that domain, which may belong to someone else.
 */
export async function checkDomain(domain: MailDomain, operationId: string) {
  await applyDomain(domain, operationId)
  const mail = await serverOf(domain)
  const server = await Server.findOrFail(mail.serverId)
  const checks = await checkDomainDns(
    domain.name,
    mail.hostname,
    await publicAddress(mail, server),
    domain.dkim
  )
  await domain.refresh()
  domain.checks = JSON.stringify(checks)
  const started = domain.status === 'pending' && checks.mx.state === 'ok'
  if (started) domain.status = 'active'
  await domain.save()
  if (started) await applyDomain(domain, operationId)
  return { checks, started }
}

/**
 * After the panel added records: look for them, and start the domain once
 * they are seen. Only that last step needs the server.
 */
export async function lookAgain(domain: MailDomain) {
  const mail = await MailServer.findOrFail(domain.mailServerId)
  if (mail.status === 'off') return false
  const server = await Server.findOrFail(mail.serverId)
  const checks = await checkDomainDns(
    domain.name,
    mail.hostname,
    await publicAddress(mail, server),
    domain.dkim
  )
  domain.checks = JSON.stringify(checks)
  await domain.save()
  return domain.status === 'pending' && checks.mx.state === 'ok'
}

export async function checkServer(mail: MailServer, operationId: string): Promise<ServerChecks> {
  const server = await Server.findOrFail(mail.serverId)
  let engine: EngineStatus | null = null
  let failure: string | null = null
  try {
    engine = (await runOnServer(server.id, 'mail.status', {}, operationId, 75_000)) as EngineStatus
    if (!engine.installed) failure = 'The mail server is not set up on this server any more'
    else if (!engine.running) failure = 'The mail server is not running'
  } catch (error) {
    failure = message(error)
  }
  const checks: ServerChecks = {
    engine,
    dns: await checkHostDns(mail.hostname, await publicAddress(mail, server)),
    checkedAt: DateTime.now().toISO()!,
  }
  mail.merge({
    checks: JSON.stringify(checks),
    status: failure ? 'error' : 'active',
    lastError: failure,
  })
  await mail.save()
  return checks
}

/** Deleted mailboxes whose time is up. */
export const expiredMailboxes = () =>
  Mailbox.query()
    .where('status', 'deleted')
    .where(
      'deleted_at',
      '<',
      DateTime.now().minus({ days: KEEP_DAYS }).toUTC().toSQL({ includeOffset: false })!
    )

const iso = (d: DateTime | null) => d?.toISO() ?? null

export function presentServer(mail: MailServer, name: string) {
  return {
    id: mail.id,
    serverId: mail.serverId,
    server: name,
    hostname: mail.hostname,
    status: mail.status,
    lastError: mail.lastError,
    checks: parseChecks<ServerChecks>(mail.checks),
    settings: mailSettings(mail),
  }
}

export async function presentDomain(domain: MailDomain, mail: MailServer) {
  const boxes = await Mailbox.query().where('mail_domain_id', domain.id).orderBy('name')
  const aliases = await MailAlias.query().where('mail_domain_id', domain.id).orderBy('name')
  const checks = parseChecks<DomainChecks>(domain.checks)
  const byId = new Map(boxes.map((b) => [b.id, b.name]))
  return {
    id: domain.id,
    name: domain.name,
    serverId: mail.serverId,
    hostname: mail.hostname,
    webmail: mailSettings(mail).webmail,
    relay: mailSettings(mail).relay?.host ?? null,
    status: domain.status,
    lastError: domain.lastError,
    checkedAt: checks?.checkedAt ?? null,
    dnsAddedAt: iso(domain.dnsAddedAt),
    catchAll: domain.catchAllId ? (byId.get(domain.catchAllId) ?? null) : null,
    records: dnsRecords(domain.name, mail.hostname, domain.dkim).map((r) => ({
      ...r,
      check: checks?.[r.key] ?? null,
    })),
    mailboxes: boxes.map((b) => ({
      id: b.id,
      address: `${b.name}@${domain.name}`,
      displayName: b.displayName,
      quotaMb: b.quotaMb,
      status: b.status,
      paused: b.status === 'paused' ? parseChecks<Pause>(b.paused) : null,
      forwardTo: b.forwardTo?.split(' ') ?? [],
      forwardKeep: Boolean(b.forwardKeep),
      projectId: b.projectId,
      ready: Boolean(b.onServer),
      usedMb: b.usedBytes === null ? null : Math.round((Number(b.usedBytes) / 1048576) * 10) / 10,
      deletedAt: iso(b.deletedAt),
      goneAt: iso(b.deletedAt?.plus({ days: KEEP_DAYS }) ?? null),
    })),
    aliases: aliases.map((a) => ({
      address: `${a.name}@${domain.name}`,
      mailbox: `${byId.get(a.mailboxId)}@${domain.name}`,
    })),
  }
}
