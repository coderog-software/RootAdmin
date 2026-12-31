import vine from '@vinejs/vine'
import { isIPv4 } from 'node:net'
import { DateTime } from 'luxon'
import Domain from '#models/domain'
import MailAlias from '#models/mail_alias'
import Mailbox from '#models/mailbox'
import MailDomain from '#models/mail_domain'
import MailServer from '#models/mail_server'
import Server from '#models/server'
import { defineOperation } from '#app/operations/registry'
import { HOSTNAME, applyEdge } from '#services/edge'
import {
  KEEP_DAYS,
  MAX_MAILBOXES,
  applyDomain,
  assertFree,
  checkDomain,
  checkServer,
  findDomain,
  findMailbox,
  presentDomain,
  presentServer,
  serverOf,
  splitAddress,
} from '#services/mail'
import { wantRecords } from '#services/dns'
import { dnsRecords } from '#services/mail_dns'
import { installArgs } from '#services/mail_settings'
import { hashMailPassword } from '#services/mail_password'
import { runOnServer } from '#services/server_jobs'

/**
 * Email hosting (M21): a mail server per server, domains, mailboxes and
 * aliases. See mail_daily.ts for webmail, limits, the queue and more. Admins
 * only: whoever sets a mailbox's password can read its mail.
 */

const host = () => vine.string().trim().toLowerCase().maxLength(253).regex(HOSTNAME)
const address = () => vine.string().trim().toLowerCase().maxLength(254).email()
const password = () =>
  vine
    .string()
    .minLength(10)
    .maxLength(128)
    .regex(/^[^\0\r\n]*$/)
const quota = () => vine.number().withoutDecimals().min(1).max(1048576).optional().nullable()
const displayName = () =>
  vine
    .string()
    .trim()
    .maxLength(120)
    .regex(/^[^\p{Cc}]*$/u)
    .optional()
    .nullable()

const serverField = { name: 'serverId', label: 'Server', type: 'server' } as const
const domainField = {
  name: 'domain',
  label: 'Domain',
  type: 'text',
  help: 'The part after the @, e.g. example.com',
} as const
const addressField = {
  name: 'address',
  label: 'Address',
  type: 'text',
  help: 'e.g. anna@example.com',
} as const
const passwordField = {
  name: 'password',
  label: 'Password',
  type: 'text',
  sensitive: true,
  help: 'At least 10 characters. Only a hash of it is kept, on the server.',
} as const
const quotaField = {
  name: 'quotaMb',
  label: 'Space in MB',
  type: 'text',
  optional: true,
  help: 'Leave empty for no limit.',
} as const
const nameField = { name: 'displayName', label: 'Name', type: 'text', optional: true } as const

const write = { scope: 'mail:write', minRole: 'admin', version: 1 } as const
const read = { scope: 'mail:read', minRole: 'admin', version: 1 } as const
const APPLY_MS = 6 * 60_000

export async function mailServerOf(serverId: string) {
  const mail = await MailServer.findBy('server_id', serverId)
  if (!mail || mail.status === 'off') throw new Error('Email is not turned on for this server')
  return mail
}

defineOperation({
  ...write,
  name: 'mail.server.install',
  title: 'Turn on email for a server',
  description:
    'Installs a mail server (Stalwart) on a server, or updates it to the version this release uses. It opens ports 25, 465, 587, 993 and 995, and restarts when it is updated. Existing mail is kept.',
  risk: 'high',
  input: vine.create({
    serverId: vine.string().uuid(),
    hostname: host(),
    address: vine.string().trim().maxLength(15).optional().nullable(),
  }),
  fields: [
    serverField,
    {
      name: 'hostname',
      label: 'Mail server name',
      type: 'text',
      help: 'e.g. mail.example.com, with a DNS A record to this server. All mail domains use it.',
    },
    {
      name: 'address',
      label: 'Public IPv4 address',
      type: 'text',
      optional: true,
      help: 'Only when RootAdmin cannot tell, e.g. behind NAT.',
    },
  ],
  idempotent: true,
  maxAttempts: 1,
  timeoutMs: 18 * 60_000,
  async run(input: { serverId: string; hostname: string; address?: string | null }, ctx) {
    const server = await Server.find(input.serverId)
    if (!server) throw new Error('Server not found')
    const facts = server.facts ? JSON.parse(server.facts) : {}
    if (!facts.mailLatest) {
      throw new Error(
        'The agent on this server does not allow email. It needs a current agent, Caddy, and "mail": {"manage": true} in /etc/rootadmin/agent.json'
      )
    }
    if (input.hostname.split('.').length < 3) {
      throw new Error('Use a name under your domain, such as mail.example.com')
    }
    if (input.address && !isIPv4(input.address)) throw new Error('Not an IPv4 address')
    if (await Domain.findBy('hostname', input.hostname)) {
      throw new Error(`${input.hostname} is attached to an app; use another name for mail`)
    }
    if (await MailDomain.findBy('name', input.hostname)) {
      throw new Error(`${input.hostname} is a mail domain; use another name for the server`)
    }
    const other = await MailServer.findBy('hostname', input.hostname)
    if (other && other.serverId !== server.id) {
      throw new Error(`${input.hostname} is the mail server of another server`)
    }
    const existing = await MailServer.findBy('server_id', server.id)
    const mail = existing ?? new MailServer()
    mail.merge({ serverId: server.id, hostname: input.hostname, status: 'installing' })
    if (input.address !== undefined) mail.address = input.address || null
    await mail.save()
    // First, so Caddy can get the certificate.
    await wantRecords(mail.hostname)
    try {
      await runOnServer(server.id, 'mail.install', installArgs(mail), ctx.operationId, 16 * 60_000)
    } catch (error) {
      mail.merge({ status: 'error', lastError: String((error as Error).message).slice(0, 1000) })
      await mail.save()
      throw error
    }
    // Caddy gets the certificate for the name; the agent hands it on.
    await applyEdge(server.id, ctx.operationId)
    const checks = await checkServer(mail, ctx.operationId)
    return { server: server.name, hostname: mail.hostname, checks }
  },
})

defineOperation({
  ...read,
  name: 'mail.server.check',
  title: 'Check a mail server',
  description:
    'Looks at the mail server of a server: is it running, its certificate, its DNS name and reverse name, whether it can send (outgoing port 25) and whether its address is on a blocklist.',
  risk: 'low',
  input: vine.create({ serverId: vine.string().uuid() }),
  fields: [serverField],
  idempotent: true,
  maxAttempts: 1,
  timeoutMs: 120_000,
  async run(input: { serverId: string }, ctx) {
    return checkServer(await mailServerOf(input.serverId), ctx.operationId)
  },
})

defineOperation({
  ...write,
  name: 'mail.server.stop',
  title: 'Turn off email for a server',
  description:
    'Stops the mail server. Nobody can sign in, and mail for all its domains is not accepted: senders try again for some days, then give up. All mail and settings are kept, and turning it on again brings them back.',
  risk: 'high',
  input: vine.create({ serverId: vine.string().uuid() }),
  fields: [serverField],
  idempotent: true,
  maxAttempts: 1,
  timeoutMs: 4 * 60_000,
  async run(input: { serverId: string }, ctx) {
    const mail = await mailServerOf(input.serverId)
    await runOnServer(mail.serverId, 'mail.stop', {}, ctx.operationId, 150_000)
    mail.merge({ status: 'off', lastError: null, checks: null })
    await mail.save()
    await applyEdge(mail.serverId, ctx.operationId)
    return { hostname: mail.hostname, stopped: true }
  },
})

defineOperation({
  ...write,
  name: 'mail.domain.add',
  title: 'Add a mail domain',
  description:
    'Adds a domain for mailboxes to a server that has email. It answers with the DNS records to add; a connected DNS provider gets them by itself. The domain starts working when its MX record points at the server.',
  risk: 'medium',
  input: vine.create({ serverId: vine.string().uuid(), domain: host() }),
  fields: [serverField, domainField],
  idempotent: true,
  maxAttempts: 1,
  timeoutMs: APPLY_MS,
  async run(input: { serverId: string; domain: string }, ctx) {
    const mail = await mailServerOf(input.serverId)
    if (await MailServer.findBy('hostname', input.domain)) {
      throw new Error(`${input.domain} is the name of a mail server; use another domain`)
    }
    const existing = await MailDomain.findBy('name', input.domain)
    if (existing && existing.mailServerId !== mail.id) {
      throw new Error(`${input.domain} already has email on another server`)
    }
    const domain =
      existing ??
      (await MailDomain.create({ mailServerId: mail.id, name: input.domain, status: 'pending' }))
    const { checks } = await checkDomain(domain, ctx.operationId)
    const complete = dnsRecords(domain.name, mail.hostname, domain.dkim).every(
      (r) => checks[r.key].state === 'ok'
    )
    const records = complete ? null : await wantRecords(domain.name)
    return { ...(await presentDomain(domain, mail)), note: records }
  },
})

defineOperation({
  ...read,
  name: 'mail.domain.check',
  title: 'Check a mail domain',
  description:
    'Compares the DNS records of a mail domain with what they should be, and starts a waiting domain once its MX record points at the server. Also sends the domain to the mail server again, which repairs a change it missed.',
  risk: 'low',
  input: vine.create({ domain: host() }),
  fields: [domainField],
  idempotent: true,
  maxAttempts: 1,
  timeoutMs: 2 * APPLY_MS,
  async run(input: { domain: string }, ctx) {
    const domain = await findDomain(input.domain)
    const { started } = await checkDomain(domain, ctx.operationId)
    const { records, status } = await presentDomain(domain, await serverOf(domain))
    return { domain: domain.name, status, started, records }
  },
})

defineOperation({
  ...write,
  name: 'mail.domain.set',
  title: 'Change a mail domain',
  description:
    'Turns a mail domain on or off, and sets where mail for unknown addresses goes. Turning it on by hand skips the DNS check: this server then keeps all mail its users send to that domain, so only do it for a domain that is yours.',
  risk: 'medium',
  input: vine.create({
    domain: host(),
    active: vine.boolean().optional(),
    catchAll: address().optional().nullable(),
  }),
  fields: [
    domainField,
    { name: 'active', label: 'On', type: 'boolean', optional: true },
    {
      name: 'catchAll',
      label: 'Mail for unknown addresses goes to',
      type: 'text',
      optional: true,
      help: 'A mailbox of this domain. Attracts spam; off is better.',
    },
  ],
  idempotent: true,
  maxAttempts: 1,
  timeoutMs: APPLY_MS,
  async run(input: { domain: string; active?: boolean; catchAll?: string | null }, ctx) {
    const domain = await findDomain(input.domain)
    await serverOf(domain)
    if (input.active !== undefined) domain.status = input.active ? 'active' : 'disabled'
    if (input.catchAll !== undefined) {
      const target = input.catchAll ? await findMailbox(input.catchAll) : null
      if (target && target.domain.id !== domain.id) {
        throw new Error('The mailbox must be on the same domain')
      }
      domain.catchAllId = target?.box.id ?? null
    }
    await domain.save()
    await applyDomain(domain, ctx.operationId)
    return { domain: domain.name, status: domain.status, catchAll: input.catchAll ?? null }
  },
})

defineOperation({
  ...write,
  name: 'mail.domain.remove',
  title: 'Remove a mail domain',
  description:
    'Removes a domain from the mail server. Its mailboxes must be deleted first; those still waiting to be deleted for good are deleted now, with their mail.',
  risk: 'high',
  input: vine.create({ domain: host() }),
  fields: [domainField],
  idempotent: true,
  maxAttempts: 1,
  timeoutMs: APPLY_MS,
  async run(input: { domain: string }, ctx) {
    const domain = await MailDomain.findBy('name', input.domain)
    if (!domain) return { domain: input.domain, removed: false }
    const boxes = await Mailbox.query().where('mail_domain_id', domain.id)
    const left = boxes.filter((b) => b.status !== 'deleted').length
    if (left) throw new Error(`${domain.name} still has ${left} mailboxes; delete them first`)
    const mail = await serverOf(domain)
    await runOnServer(
      mail.serverId,
      'mail.remove',
      { domain: domain.name, mailboxes: boxes.map((b) => b.id) },
      ctx.operationId,
      5 * 60_000
    )
    await domain.delete()
    return { domain: domain.name, removed: true }
  },
})

defineOperation({
  ...write,
  name: 'mail.mailbox.create',
  title: 'Create a mailbox',
  description: 'Creates a mailbox on a mail domain. Mail apps sign in with the full address.',
  risk: 'medium',
  input: vine.create({
    address: address(),
    password: password(),
    displayName: displayName(),
    quotaMb: quota(),
  }),
  fields: [addressField, passwordField, nameField, quotaField],
  idempotent: false,
  timeoutMs: APPLY_MS,
  prepare: hashed,
  async run(
    input: {
      address: string
      password: string
      displayName?: string | null
      quotaMb?: number | null
    },
    ctx
  ) {
    const { local, domain: name } = splitAddress(input.address)
    const domain = await findDomain(name)
    const mail = await serverOf(domain)
    await assertFree(domain, local)
    const count = await Mailbox.query().where('mail_domain_id', domain.id).count('* as total')
    if (Number(count[0].$extras.total) >= MAX_MAILBOXES) {
      throw new Error(`A domain can have ${MAX_MAILBOXES} mailboxes`)
    }
    const box = await Mailbox.create({
      mailDomainId: domain.id,
      name: local,
      engineName: local,
      displayName: input.displayName || null,
      quotaMb: input.quotaMb ?? null,
      status: 'active',
      onServer: false,
    })
    await applyDomain(domain, ctx.operationId, {
      password: { mailboxId: box.id, hash: input.password },
    })
    return {
      address: `${local}@${domain.name}`,
      server: mail.hostname,
      note: domain.status === 'active' ? null : 'It works once the domain is on.',
    }
  },
})

/** Replace the password by its hash before anything is stored. */
async function hashed<T extends { address: string; password: string }>(input: T): Promise<T> {
  return { ...input, password: await hashMailPassword(input.address, input.password) }
}

defineOperation({
  ...write,
  name: 'mail.mailbox.set',
  title: 'Change a mailbox',
  description:
    'Changes the name, the space or whether a mailbox is on. Someone whose mailbox is off is signed out and cannot sign in or send; mail still arrives in it. Turning on a mailbox that was paused for sending too much lets it send again: give it a new password first.',
  risk: 'medium',
  input: vine.create({
    address: address(),
    enabled: vine.boolean().optional(),
    displayName: displayName(),
    quotaMb: quota(),
  }),
  fields: [
    addressField,
    { name: 'enabled', label: 'On', type: 'boolean', optional: true },
    nameField,
    quotaField,
  ],
  idempotent: true,
  maxAttempts: 1,
  timeoutMs: APPLY_MS,
  async run(
    input: {
      address: string
      enabled?: boolean
      displayName?: string | null
      quotaMb?: number | null
    },
    ctx
  ) {
    const { domain, box } = await findMailbox(input.address)
    await serverOf(domain)
    const resume = input.enabled === true
    if (resume) box.merge({ status: 'active', paused: null })
    else if (input.enabled === false) box.status = 'disabled'
    if (input.displayName !== undefined) box.displayName = input.displayName || null
    if (input.quotaMb !== undefined) box.quotaMb = input.quotaMb
    await box.save()
    await applyDomain(domain, ctx.operationId, { resume: resume ? [box.id] : [] })
    await box.refresh()
    return { address: input.address, status: box.status, quotaMb: box.quotaMb }
  },
})

defineOperation({
  ...write,
  name: 'mail.mailbox.password',
  title: 'Set a mailbox password',
  description: 'Gives a mailbox a new password. The old one stops working at once.',
  risk: 'high',
  input: vine.create({ address: address(), password: password() }),
  fields: [addressField, passwordField],
  idempotent: true,
  maxAttempts: 1,
  timeoutMs: APPLY_MS,
  prepare: hashed,
  async run(input: { address: string; password: string }, ctx) {
    const { domain, box } = await findMailbox(input.address)
    await applyDomain(domain, ctx.operationId, {
      password: { mailboxId: box.id, hash: input.password },
    })
    return { address: input.address, changed: true }
  },
})

defineOperation({
  ...write,
  name: 'mail.mailbox.delete',
  title: 'Delete a mailbox',
  description: `Deletes a mailbox and its aliases. New mail for it is refused at once. The mail in it is kept for ${KEEP_DAYS} days, and until then the mailbox can be restored.`,
  risk: 'high',
  input: vine.create({ address: address() }),
  fields: [addressField],
  idempotent: true,
  maxAttempts: 1,
  timeoutMs: APPLY_MS,
  async run(input: { address: string }, ctx) {
    const { domain, box } = await findMailbox(input.address)
    await serverOf(domain)
    const aliases = await MailAlias.query().where('mailbox_id', box.id)
    await MailAlias.query().where('mailbox_id', box.id).delete()
    if (domain.catchAllId === box.id) {
      domain.catchAllId = null
      await domain.save()
    }
    const at = DateTime.now()
    if (box.onServer) {
      box.merge({
        status: 'deleted',
        deletedAt: at,
        engineName: `deleted-${box.id.replaceAll('-', '').slice(0, 16)}`,
      })
      await box.save()
    } else await box.delete()
    await applyDomain(domain, ctx.operationId)
    return {
      address: input.address,
      removedAliases: aliases.map((a) => `${a.name}@${domain.name}`),
      mailboxId: box.id,
      keptUntil: box.onServer ? at.plus({ days: KEEP_DAYS }).toISO() : null,
    }
  },
})

const mailboxIdField = { name: 'mailboxId', label: 'Mailbox id', type: 'text' } as const

defineOperation({
  ...write,
  name: 'mail.mailbox.restore',
  title: 'Restore a deleted mailbox',
  description:
    'Brings a deleted mailbox back with its mail and password, as long as its address is free. Its aliases must be added again.',
  risk: 'medium',
  input: vine.create({ mailboxId: vine.string().uuid() }),
  fields: [mailboxIdField],
  idempotent: true,
  maxAttempts: 1,
  timeoutMs: APPLY_MS,
  async run(input: { mailboxId: string }, ctx) {
    const box = await Mailbox.find(input.mailboxId)
    if (!box) throw new Error('This mailbox is gone for good')
    const domain = await MailDomain.findOrFail(box.mailDomainId)
    await serverOf(domain)
    if (box.status === 'deleted') {
      await assertFree(domain, box.name)
      box.merge({ status: 'active', deletedAt: null, engineName: box.name })
      await box.save()
      await applyDomain(domain, ctx.operationId)
    }
    return { address: `${box.name}@${domain.name}`, restored: true }
  },
})

defineOperation({
  ...write,
  name: 'mail.mailbox.purge',
  title: 'Delete a mailbox for good',
  description:
    'Deletes the mail of a mailbox that was deleted before. This cannot be undone. It happens by itself when its time is up.',
  risk: 'high',
  input: vine.create({ mailboxId: vine.string().uuid() }),
  fields: [mailboxIdField],
  idempotent: true,
  maxAttempts: 1,
  timeoutMs: APPLY_MS,
  async run(input: { mailboxId: string }, ctx) {
    const box = await Mailbox.find(input.mailboxId)
    if (!box) return { mailboxId: input.mailboxId, purged: false }
    if (box.status !== 'deleted') throw new Error('Delete the mailbox first')
    const domain = await MailDomain.findOrFail(box.mailDomainId)
    await applyDomain(domain, ctx.operationId, { purge: [box.id] })
    return { mailboxId: box.id, address: `${box.name}@${domain.name}`, purged: true }
  },
})

defineOperation({
  ...write,
  name: 'mail.alias.set',
  title: 'Add an alias',
  description:
    'Mail for the alias arrives in the mailbox, and its owner may send as the alias. An alias that exists moves to the mailbox given here.',
  risk: 'medium',
  input: vine.create({ alias: address(), mailbox: address() }),
  fields: [
    { name: 'alias', label: 'Alias', type: 'text', help: 'e.g. sales@example.com' },
    { name: 'mailbox', label: 'Delivers to', type: 'text', help: 'A mailbox of the same domain' },
  ],
  idempotent: true,
  maxAttempts: 1,
  timeoutMs: APPLY_MS,
  async run(input: { alias: string; mailbox: string }, ctx) {
    const { local, domain: name } = splitAddress(input.alias)
    const { domain, box } = await findMailbox(input.mailbox)
    if (domain.name !== name) throw new Error('The alias and the mailbox must share a domain')
    await serverOf(domain)
    const existing = await MailAlias.query()
      .where('mail_domain_id', domain.id)
      .where('name', local)
      .first()
    if (existing) {
      existing.mailboxId = box.id
      await existing.save()
    } else {
      await assertFree(domain, local)
      await MailAlias.create({ mailDomainId: domain.id, mailboxId: box.id, name: local })
    }
    await applyDomain(domain, ctx.operationId)
    return { alias: input.alias, mailbox: input.mailbox }
  },
})

defineOperation({
  ...write,
  name: 'mail.alias.remove',
  title: 'Remove an alias',
  description: 'Mail for this alias is refused from now on. The mailbox stays.',
  risk: 'medium',
  input: vine.create({ alias: address() }),
  fields: [{ name: 'alias', label: 'Alias', type: 'text' }],
  idempotent: true,
  maxAttempts: 1,
  timeoutMs: APPLY_MS,
  async run(input: { alias: string }, ctx) {
    const { local, domain: name } = splitAddress(input.alias)
    const domain = await findDomain(name)
    const alias = await MailAlias.query()
      .where('mail_domain_id', domain.id)
      .where('name', local)
      .first()
    if (!alias) return { alias: input.alias, removed: false }
    await alias.delete()
    await applyDomain(domain, ctx.operationId)
    return { alias: input.alias, removed: true }
  },
})

defineOperation({
  ...read,
  name: 'mail.list',
  title: 'List email',
  description:
    'Mail servers, mail domains with their DNS records, mailboxes and aliases. Never passwords or mail.',
  risk: 'low',
  input: vine.create({ domain: host().optional() }),
  fields: [{ ...domainField, optional: true }],
  idempotent: true,
  maxAttempts: 1,
  async run(input: { domain?: string }) {
    const servers = await MailServer.query().orderBy('hostname')
    const all = await Server.all()
    const names = new Map(all.map((s) => [s.id, s.name]))
    const byId = new Map(servers.map((s) => [s.id, s]))
    const query = MailDomain.query().orderBy('name')
    if (input.domain) query.where('name', input.domain)
    const domains = []
    for (const d of await query) {
      const full = await presentDomain(d, byId.get(d.mailServerId)!)
      // All domains at once would be large: records and mailboxes come per domain.
      domains.push(
        input.domain ? full : { name: d.name, status: d.status, mailboxes: full.mailboxes.length }
      )
    }
    return {
      servers: servers.map((s) => presentServer(s, names.get(s.serverId) ?? 'Unknown')),
      domains,
    }
  },
})
