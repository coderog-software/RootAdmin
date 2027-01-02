import type MailServer from '#models/mail_server'

/**
 * Settings of a mail server beyond its name (M21): kept as one JSON value and
 * sent whole to the agent, which brings the engine in line.
 */
export type MailSettings = {
  /** Serve the web client on the mail server's name. */
  webmail: boolean
  /** Receivers an hour for one mailbox, messages an hour for one domain. */
  mailboxHour: number
  domainHour: number
  /** Pause a mailbox that reaches its limit or gets many bounces. */
  pause: boolean
  /** Senders that are never, or always, spam: addresses and domains. */
  allow: string[]
  block: string[]
  /** An SMTP service that delivers outgoing mail. Its password is apart. */
  relay: { host: string; port: number; username: string | null } | null
}

const defaults: MailSettings = {
  webmail: false,
  mailboxHour: 200,
  domainHour: 2000,
  pause: true,
  allow: [],
  block: [],
  relay: null,
}

export const mailSettings = (mail: MailServer): MailSettings => ({
  ...defaults,
  ...(mail.settings ? (JSON.parse(mail.settings) as Partial<MailSettings>) : {}),
})

/** What the agent's mail.install job takes. */
export function installArgs(mail: MailServer) {
  const s = mailSettings(mail)
  return {
    hostname: mail.hostname,
    webmail: s.webmail,
    mailbox_hour: s.mailboxHour,
    domain_hour: s.domainHour,
    pause: s.pause,
    allow: s.allow,
    block: s.block,
    ...(s.relay
      ? {
          relay: {
            host: s.relay.host,
            port: s.relay.port,
            ...(s.relay.username
              ? { username: s.relay.username, password: mail.revealRelaySecret() ?? '' }
              : {}),
          },
        }
      : {}),
  }
}
