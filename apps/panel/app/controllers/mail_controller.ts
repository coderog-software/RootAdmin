import MailDomain from '#models/mail_domain'
import MailServer from '#models/mail_server'
import Project from '#models/project'
import Mailbox from '#models/mailbox'
import Server from '#models/server'
import { helperFor } from '#services/dns'
import { type Queue, parseChecks, presentDomain, presentServer } from '#services/mail'
import type { HttpContext } from '@adonisjs/core/http'

/** Email (M21). Admin routes only. Changes go through mail.* operations. */
export default class MailController {
  async index(ctx: HttpContext) {
    const [servers, mailServers, domains, boxes] = await Promise.all([
      Server.query().whereNotNull('enrolled_at').whereNull('disabled_at').orderBy('name'),
      MailServer.query().orderBy('hostname'),
      MailDomain.query().orderBy('name'),
      Mailbox.query()
        .whereNot('status', 'deleted')
        .groupBy('mail_domain_id')
        .select('mail_domain_id')
        .count('* as total'),
    ])
    const names = new Map(servers.map((s) => [s.id, s.name]))
    const latest = new Map(
      servers.map((s) => [s.id, (s.facts ? JSON.parse(s.facts).mailLatest : null) ?? null])
    )
    const hosts = new Map(mailServers.map((m) => [m.id, m]))
    const counts = new Map(boxes.map((b) => [b.mailDomainId, Number(b.$extras.total)]))
    const taken = new Set(mailServers.filter((m) => m.status !== 'off').map((m) => m.serverId))
    const helpers = new Map<string, string | null>()
    for (const m of mailServers) {
      const helper = await helperFor(m.hostname)
      helpers.set(m.id, helper.provider)
    }
    return ctx.inertia.render('email/index', {
      mailServers: mailServers.map((m) => ({
        dns: helpers.get(m.id) ?? null,
        ...presentServer(m, names.get(m.serverId) ?? 'Unknown'),
        latest: latest.get(m.serverId) as string | null,
      })),
      domains: domains.map((d) => ({
        id: d.id,
        name: d.name,
        status: d.status,
        lastError: d.lastError,
        hostname: hosts.get(d.mailServerId)?.hostname ?? '',
        mailboxes: counts.get(d.id) ?? 0,
      })),
      // Servers that could run email, and why the others cannot.
      servers: servers
        .filter((s) => !taken.has(s.id))
        .map((s) => ({ id: s.id, name: s.name, allowed: Boolean(latest.get(s.id)) })),
    })
  }

  /** Outgoing mail and settings of one mail server. */
  async server(ctx: HttpContext) {
    const mail = await MailServer.findOrFail(ctx.params.id)
    const server = await Server.findOrFail(mail.serverId)
    return ctx.inertia.render('email/server', {
      mail: presentServer(mail, server.name),
      queue: parseChecks<Queue>(mail.queue),
    })
  }

  async show(ctx: HttpContext) {
    const domain = await MailDomain.findOrFail(ctx.params.id)
    const mail = await MailServer.findOrFail(domain.mailServerId)
    const projects = await Project.query().select('id', 'name').orderBy('name')
    return ctx.inertia.render('email/show', {
      projects: projects.map((p) => ({ id: p.id, name: p.name })),
      domain: await presentDomain(domain, mail),
      serverOff: mail.status === 'off',
      dns: await helperFor(domain.name),
    })
  }
}
