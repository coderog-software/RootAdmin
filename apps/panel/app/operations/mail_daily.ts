import vine from '@vinejs/vine'
import { randomInt } from 'node:crypto'
import Build from '#models/build'
import EnvVar from '#models/env_var'
import Mailbox from '#models/mailbox'
import MailDomain from '#models/mail_domain'
import type MailServer from '#models/mail_server'
import Project from '#models/project'
import { defineOperation, type RunContext } from '#app/operations/registry'
import { mailServerOf } from '#app/operations/mail'
import { ENVIRONMENTS, type Environment } from '#services/deploys'
import { HOSTNAME, applyEdge } from '#services/edge'
import {
  applyDomain,
  assertFree,
  findDomain,
  findMailbox,
  readQueue,
  serverOf,
  splitAddress,
} from '#services/mail'
import { hashMailPassword } from '#services/mail_password'
import { type MailSettings, installArgs, mailSettings } from '#services/mail_settings'
import { runOnServer } from '#services/server_jobs'

/**
 * Email hosting, daily use and safety (M21 phase 2): webmail, sending limits,
 * who counts as spam, a relay, the queue, forwarding, and SMTP for projects.
 */

const address = () => vine.string().trim().toLowerCase().maxLength(254).email()
const serverField = { name: 'serverId', label: 'Server', type: 'server' } as const
const write = { scope: 'mail:write', minRole: 'admin', version: 1, maxAttempts: 1 } as const
const INSTALL_MS = 18 * 60_000
const APPLY_MS = 6 * 60_000

/** Save the settings, then bring the mail server in line. */
async function change(mail: MailServer, patch: Partial<MailSettings>, ctx: RunContext) {
  const before = mailSettings(mail)
  const next = { ...before, ...patch }
  mail.settings = JSON.stringify(next)
  await mail.save()
  try {
    await runOnServer(
      mail.serverId,
      'mail.install',
      installArgs(mail),
      ctx.operationId,
      16 * 60_000
    )
    if (before.webmail !== next.webmail) await applyEdge(mail.serverId, ctx.operationId)
  } catch (error) {
    throw new Error(
      `Saved, but the mail server did not take it: ${(error as Error).message}. Run this again once that is solved.`
    )
  }
  return next
}

const limit = (max: number) => vine.number().withoutDecimals().min(1).max(max).optional()

defineOperation({
  ...write,
  name: 'mail.server.set',
  title: 'Change a mail server',
  description:
    'Turns webmail on or off, and sets how much may be sent. Webmail is a website on the mail server name where people sign in with their address and password. A mailbox that reaches its limit, or gets many messages back, is paused and an alert is sent: that is how a stolen password shows. The mail server may restart, which takes seconds.',
  risk: 'medium',
  input: vine.create({
    serverId: vine.string().uuid(),
    webmail: vine.boolean().optional(),
    mailboxHour: limit(100_000),
    domainHour: limit(1_000_000),
    pause: vine.boolean().optional(),
  }),
  fields: [
    serverField,
    { name: 'webmail', label: 'Webmail', type: 'boolean', optional: true },
    {
      name: 'mailboxHour',
      label: 'Receivers per hour for one mailbox',
      type: 'text',
      optional: true,
      help: 'A message to 10 people counts as 10. 200 to start with.',
    },
    {
      name: 'domainHour',
      label: 'Messages per hour for one domain',
      type: 'text',
      optional: true,
      help: '2000 to start with.',
    },
    {
      name: 'pause',
      label: 'Pause mailboxes that send too much',
      type: 'boolean',
      optional: true,
    },
  ],
  idempotent: true,
  timeoutMs: INSTALL_MS,
  async run(
    input: {
      serverId: string
      webmail?: boolean
      mailboxHour?: number
      domainHour?: number
      pause?: boolean
    },
    ctx
  ) {
    const mail = await mailServerOf(input.serverId)
    const { serverId, ...given } = input
    const patch = Object.fromEntries(Object.entries(given).filter(([, v]) => v !== undefined))
    const { webmail, mailboxHour, domainHour, pause } = await change(mail, patch, ctx)
    return {
      hostname: mail.hostname,
      webmail: webmail ? `https://${mail.hostname}` : null,
      mailboxHour,
      domainHour,
      pause,
    }
  },
})

/** Addresses and domains from text, separated by spaces, commas or new lines. */
export function senderList(text: string): string[] {
  const list = [
    ...new Set(
      text
        .toLowerCase()
        .split(/[\s,;]+/)
        .map((s) => s.replace(/^@/, ''))
        .filter(Boolean)
    ),
  ]
  for (const s of list) {
    const [local, domain, extra] = s.includes('@') ? s.split('@') : ['x', s]
    if (extra !== undefined || !/^[a-z0-9.!#$%&*+/=?^_{|}~-]{1,64}$/.test(local)) {
      throw new Error(`"${s}" is not an address or a domain`)
    }
    if (!HOSTNAME.test(domain ?? '')) throw new Error(`"${s}" is not an address or a domain`)
  }
  if (list.length > 500) throw new Error('A list can have 500 senders')
  return list
}

defineOperation({
  ...write,
  name: 'mail.senders.set',
  title: 'Allow or block senders',
  description:
    'Sets which senders the spam filter trusts or refuses, for every mailbox on a mail server. A trusted sender must also prove who it is (DMARC), because anyone can write any name on a message. Each list given here replaces the old one.',
  risk: 'medium',
  input: vine.create({
    serverId: vine.string().uuid(),
    allow: vine.string().maxLength(64_000).optional().nullable(),
    block: vine.string().maxLength(64_000).optional().nullable(),
  }),
  fields: [
    serverField,
    {
      name: 'allow',
      label: 'Never spam',
      type: 'text',
      optional: true,
      help: 'Addresses or domains, separated by spaces.',
    },
    {
      name: 'block',
      label: 'Always refused',
      type: 'text',
      optional: true,
      help: 'Addresses or domains, separated by spaces.',
    },
  ],
  idempotent: true,
  timeoutMs: INSTALL_MS,
  async run(input: { serverId: string; allow?: string | null; block?: string | null }, ctx) {
    const mail = await mailServerOf(input.serverId)
    const patch: Partial<MailSettings> = {}
    if (input.allow !== undefined) patch.allow = senderList(input.allow ?? '')
    if (input.block !== undefined) patch.block = senderList(input.block ?? '')
    const { allow, block } = await change(mail, patch, ctx)
    const both = allow.filter((s) => block.includes(s))
    return { hostname: mail.hostname, allow, block, note: both.length ? `Refused: ${both}` : null }
  },
})

defineOperation({
  ...write,
  name: 'mail.relay.set',
  title: 'Send through another mail service',
  description:
    'All outgoing mail of a server goes through an SMTP service such as Amazon SES or Postmark, for providers that close port 25 or addresses with a bad name. That service then sees the mail. Leave the server empty to deliver directly again. The connection is always encrypted.',
  risk: 'high',
  input: vine.create({
    serverId: vine.string().uuid(),
    host: vine.string().trim().toLowerCase().maxLength(253).regex(HOSTNAME).optional().nullable(),
    port: vine.number().withoutDecimals().min(1).max(65535).optional(),
    username: vine.string().trim().maxLength(254).optional().nullable(),
    password: vine
      .string()
      .maxLength(1024)
      .regex(/^[^\0\r\n]*$/)
      .optional()
      .nullable(),
  }),
  fields: [
    serverField,
    {
      name: 'host',
      label: 'SMTP server',
      type: 'text',
      optional: true,
      help: 'e.g. smtp.example.com. Empty: deliver directly.',
    },
    {
      name: 'port',
      label: 'Port',
      type: 'text',
      optional: true,
      help: '587 (the default) or 465.',
    },
    { name: 'username', label: 'User name', type: 'text', optional: true },
    { name: 'password', label: 'Password', type: 'text', optional: true, sensitive: true },
  ],
  idempotent: true,
  timeoutMs: INSTALL_MS,
  async run(
    input: {
      serverId: string
      host?: string | null
      port?: number
      username?: string | null
      password?: string | null
    },
    ctx
  ) {
    const mail = await mailServerOf(input.serverId)
    if (!input.host) {
      mail.setRelaySecret(null)
      await change(mail, { relay: null }, ctx)
      return { hostname: mail.hostname, relay: null }
    }
    const username = input.username || null
    const old = mailSettings(mail).relay
    if (input.password) mail.setRelaySecret(input.password)
    // Never hand the old password to another service.
    else if (old?.host !== input.host || old?.username !== username) mail.setRelaySecret(null)
    if (Boolean(username) !== Boolean(mail.relaySecret)) {
      throw new Error('The service needs a user name and a password, or neither')
    }
    const relay = { host: input.host, port: input.port ?? 587, username }
    await change(mail, { relay }, ctx)
    return {
      hostname: mail.hostname,
      relay,
      note: 'Add what this service asks for to the SPF record of each mail domain.',
    }
  },
})

defineOperation({
  ...write,
  scope: 'mail:read',
  name: 'mail.queue',
  title: 'Look at outgoing mail',
  description:
    'Messages that wait to be delivered, each with what the other server said, and the latest ones that were refused. Senders and receivers, never subjects or text.',
  risk: 'low',
  input: vine.create({ serverId: vine.string().uuid() }),
  fields: [serverField],
  idempotent: true,
  timeoutMs: 120_000,
  async run(input: { serverId: string }, ctx) {
    return readQueue(await mailServerOf(input.serverId), ctx.operationId)
  },
})

defineOperation({
  ...write,
  name: 'mail.queue.set',
  title: 'Send again or delete waiting mail',
  description:
    'Tries messages again now, or deletes them so they are never delivered. Name one message, or a sender for all of theirs, e.g. to get rid of what a hacked mailbox left behind.',
  risk: 'medium',
  input: vine.create({
    serverId: vine.string().uuid(),
    action: vine.enum(['retry', 'delete']),
    message: vine
      .string()
      .regex(/^[A-Za-z0-9_-]{1,64}$/)
      .optional(),
    sender: address().optional(),
  }),
  fields: [
    serverField,
    { name: 'action', label: 'Action', type: 'select', options: ['retry', 'delete'] },
    { name: 'message', label: 'Message id', type: 'text', optional: true },
    { name: 'sender', label: 'Or everything from', type: 'text', optional: true },
  ],
  idempotent: true,
  timeoutMs: 8 * 60_000,
  async run(input: { serverId: string; action: string; message?: string; sender?: string }, ctx) {
    const mail = await mailServerOf(input.serverId)
    if (Boolean(input.message) === Boolean(input.sender)) {
      throw new Error('Name a message or a sender')
    }
    const out = (await runOnServer(
      mail.serverId,
      'mail.queue.set',
      {
        action: input.action,
        ...(input.message ? { ids: [input.message] } : { sender: input.sender }),
      },
      ctx.operationId,
      5 * 60_000
    )) as { changed: number }
    const queue = await readQueue(mail, ctx.operationId)
    return { action: input.action, changed: out.changed, waiting: queue.total }
  },
})

defineOperation({
  ...write,
  name: 'mail.mailbox.forward',
  title: 'Forward a mailbox',
  description:
    'Passes new mail on to other addresses, with or without a copy in the mailbox. Spam is not passed on: it waits in Junk. Leave the addresses empty to stop. While it is on, rules the person made in webmail do not run and they cannot make new ones; their away message still works.',
  risk: 'high',
  input: vine.create({
    address: address(),
    to: vine.string().trim().toLowerCase().maxLength(2600).optional().nullable(),
    keep: vine.boolean().optional(),
  }),
  fields: [
    { name: 'address', label: 'Mailbox', type: 'text', help: 'e.g. anna@example.com' },
    {
      name: 'to',
      label: 'Forward to',
      type: 'text',
      optional: true,
      help: 'Up to 10 addresses, separated by spaces. Empty: stop forwarding.',
    },
    { name: 'keep', label: 'Keep a copy', type: 'boolean', optional: true },
  ],
  idempotent: true,
  timeoutMs: APPLY_MS,
  async run(input: { address: string; to?: string | null; keep?: boolean }, ctx) {
    const { domain, box } = await findMailbox(input.address)
    await serverOf(domain)
    const to = senderList(input.to ?? '')
    const bare = to.find((a) => !a.includes('@'))
    if (bare) throw new Error(`"${bare}" is not an address`)
    if (to.length > 10) throw new Error('A mailbox can forward to 10 addresses')
    if (to.includes(`${box.name}@${domain.name}`)) {
      throw new Error('A mailbox cannot forward to itself')
    }
    box.merge({ forwardTo: to.length ? to.join(' ') : null, forwardKeep: input.keep ?? true })
    await box.save()
    await applyDomain(domain, ctx.operationId)
    return { address: input.address, to, keep: box.forwardKeep }
  },
})

/** The variables a project gets. Laravel has names of its own for them. */
function variables(host: string, user: string, password: string, laravel: boolean) {
  return {
    SMTP_HOST: host,
    SMTP_PORT: '465',
    SMTP_USERNAME: user,
    SMTP_PASSWORD: password,
    SMTP_FROM: user,
    ...(laravel
      ? {
          MAIL_MAILER: 'smtp',
          MAIL_SCHEME: 'smtps',
          MAIL_ENCRYPTION: 'ssl',
          MAIL_HOST: host,
          MAIL_PORT: '465',
          MAIL_USERNAME: user,
          MAIL_PASSWORD: password,
          MAIL_FROM_ADDRESS: user,
        }
      : {}),
  }
}
const VARIABLES = Object.keys(variables('', '', '', true))

const envOf = (projectId: string, environment: string) =>
  EnvVar.query()
    .where('project_id', projectId)
    .where('environment', environment)
    .whereIn('key', VARIABLES)

const projectFields = [
  { name: 'projectId', label: 'Project id', type: 'text' },
  { name: 'environment', label: 'Environment', type: 'select', options: ENVIRONMENTS },
] as const

defineOperation({
  ...write,
  name: 'mail.project.connect',
  title: 'Let a project send mail',
  description:
    'Gives a project its own mailbox to send with, and puts the login in its environment variables (SMTP_HOST, SMTP_PORT, SMTP_USERNAME, SMTP_PASSWORD and SMTP_FROM, and the MAIL_ ones for Laravel). Used from the next deploy. Running it again gives the mailbox a new password.',
  risk: 'high',
  input: vine.create({
    projectId: vine.string().uuid(),
    environment: vine.enum(ENVIRONMENTS),
    address: address(),
  }),
  fields: [
    ...projectFields,
    {
      name: 'address',
      label: 'Sends as',
      type: 'text',
      help: 'A new address on one of your mail domains, e.g. shop@example.com',
    },
  ],
  idempotent: true,
  timeoutMs: APPLY_MS,
  async run(input: { projectId: string; environment: Environment; address: string }, ctx) {
    const project = await Project.find(input.projectId)
    if (!project) throw new Error('Project not found')
    const { local, domain: name } = splitAddress(input.address)
    const domain = await findDomain(name)
    const mail = await serverOf(domain)
    let box = await Mailbox.query()
      .where('mail_domain_id', domain.id)
      .where('engine_name', local)
      .first()
    if (box && box.projectId !== project.id) {
      // Its password would change under the person who reads it.
      throw new Error(`${input.address} is someone's mailbox; use a new address for the project`)
    }
    const current = await envOf(project.id, input.environment)
    const user = current.find((v) => v.key === 'SMTP_USERNAME')?.revealValue()
    const ours = user ? await isOurs(user, project.id) : false
    if (current.length && !ours) {
      throw new Error(
        `The project already has ${current.map((v) => v.key).join(', ')}; remove them first`
      )
    }
    if (!box) {
      await assertFree(domain, local)
      box = await Mailbox.create({
        mailDomainId: domain.id,
        name: local,
        engineName: local,
        displayName: project.name.slice(0, 120),
        quotaMb: 100,
        status: 'active',
        onServer: false,
        projectId: project.id,
      })
    }
    const password = randomPassword()
    await applyDomain(domain, ctx.operationId, {
      password: { mailboxId: box.id, hash: await hashMailPassword(input.address, password) },
    })
    const build = await Build.query()
      .where('project_id', project.id)
      .orderBy('created_at', 'desc')
      .first()
    const values = variables(mail.hostname, input.address, password, build?.framework === 'laravel')
    await envOf(project.id, input.environment).delete()
    for (const [key, value] of Object.entries(values)) {
      const v = new EnvVar()
      v.merge({ projectId: project.id, environment: input.environment, key })
      v.setValue(value)
      await v.save()
    }
    return {
      project: project.name,
      address: input.address,
      environment: input.environment,
      variables: Object.keys(values),
      note: 'Deploy the project to use them.',
    }
  },
})

/** Is this the login of a mailbox that belongs to the project? */
async function isOurs(user: string, projectId: string) {
  const [local, name] = user.split('@')
  const domain = await MailDomain.findBy('name', name ?? '')
  if (!domain) return false
  const box = await Mailbox.query()
    .where('mail_domain_id', domain.id)
    .where('name', local)
    .where('project_id', projectId)
    .first()
  return Boolean(box)
}

function randomPassword() {
  const set = 'abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789'
  return Array.from({ length: 32 }, () => set[randomInt(set.length)]).join('')
}

defineOperation({
  ...write,
  name: 'mail.project.disconnect',
  title: 'Stop a project from sending mail',
  description:
    'Removes the mail variables of a project and turns its mailboxes off, so their passwords stop working at once. The mailboxes stay until you delete them.',
  risk: 'medium',
  input: vine.create({ projectId: vine.string().uuid() }),
  fields: [projectFields[0]],
  idempotent: true,
  timeoutMs: APPLY_MS,
  async run(input: { projectId: string }, ctx) {
    const boxes = await Mailbox.query().where('project_id', input.projectId)
    for (const environment of ENVIRONMENTS) {
      const current = await envOf(input.projectId, environment)
      const user = current.find((v) => v.key === 'SMTP_USERNAME')?.revealValue()
      if (user && (await isOurs(user, input.projectId))) {
        await envOf(input.projectId, environment).delete()
      }
    }
    for (const id of new Set(boxes.map((b) => b.mailDomainId))) {
      const domain = await MailDomain.findOrFail(id)
      for (const b of boxes.filter((x) => x.mailDomainId === id && x.status !== 'deleted')) {
        b.status = 'disabled'
        await b.save()
      }
      await applyDomain(domain, ctx.operationId)
    }
    return { projectId: input.projectId, mailboxes: boxes.length }
  },
})
