import { createHmac } from 'node:crypto'
import { DateTime } from 'luxon'
import logger from '@adonisjs/core/services/logger'
import AlertChannel from '#models/alert_channel'
import AlertEvent from '#models/alert_event'
import AlertRule from '#models/alert_rule'
import AlertState from '#models/alert_state'
import { normalizeHttpUrl, safeRequest } from '#services/safe_http'
import { isEmail, sendMail, smtpConfig } from '#services/smtp'

/**
 * Alerts (M11). A rule links an event to a channel. Stateful events (a
 * server offline, CPU high, a check down) notify when they start and when
 * they end, never on every sample. One-off events (a failed deploy or cron
 * run) notify each time. Delivery happens in the background so a slow
 * webhook never holds up a heartbeat or an operation.
 */

export const ALERT_EVENTS = {
  'server.offline': { label: 'Server stops reporting', stateful: true, threshold: false },
  'server.cpu': { label: 'Server CPU is high', stateful: true, threshold: true },
  'server.memory': { label: 'Server memory is high', stateful: true, threshold: true },
  'server.disk': { label: 'Server disk is filling up', stateful: true, threshold: true },
  'uptime.down': { label: 'Uptime check fails', stateful: true, threshold: false },
  'deploy.failed': { label: 'A deploy fails', stateful: false, threshold: false },
  'cron.failed': { label: 'A cron job fails', stateful: false, threshold: false },
  'backup.failed': { label: 'A backup fails', stateful: false, threshold: false },
  'security.issue': {
    label: 'A security scan finds a new critical issue',
    stateful: false,
    threshold: false,
  },
  'security.vulnerable': {
    label: 'A deployed build has new critical or high vulnerabilities',
    stateful: false,
    threshold: false,
  },
  'mail.paused': {
    label: 'A mailbox is paused because it sent too much',
    stateful: false,
    threshold: false,
  },
  'panel.update': {
    label: 'A new RootAdmin version is available',
    stateful: false,
    threshold: false,
  },
  'customer.suspended': {
    label: 'A hosting customer is suspended',
    stateful: false,
    threshold: false,
  },
  'reseller.suspended': {
    label: 'A reseller (and its customers) is suspended',
    stateful: false,
    threshold: false,
  },
} as const

export type AlertEventName = keyof typeof ALERT_EVENTS
export const EVENT_NAMES = Object.keys(ALERT_EVENTS) as AlertEventName[]

export const CHANNEL_KINDS = ['slack', 'discord', 'webhook', 'email'] as const
export type ChannelKind = (typeof CHANNEL_KINDS)[number]

/** Check a channel target (a URL, or an address for email). Returns it normalized or an error. */
export function channelUrl(kind: ChannelKind, value: string): string | { error: string } {
  if (kind === 'email') {
    const address = value.trim().toLowerCase()
    if (!isEmail(address)) return { error: 'Enter one email address, like ops@example.com' }
    if (!smtpConfig()) {
      return { error: 'Email alerts need SMTP_HOST and SMTP_FROM in the panel environment' }
    }
    return address
  }
  const url = normalizeHttpUrl(value, { httpsOnly: true })
  if (!url) return { error: 'The URL must be https:// without a username or password' }
  const { hostname, pathname } = new URL(url)
  if (kind === 'slack' && hostname !== 'hooks.slack.com') {
    return { error: 'A Slack URL starts with https://hooks.slack.com/' }
  }
  if (
    kind === 'discord' &&
    (!['discord.com', 'discordapp.com'].includes(hostname) ||
      !pathname.startsWith('/api/webhooks/'))
  ) {
    return { error: 'A Discord URL starts with https://discord.com/api/webhooks/' }
  }
  return url
}

export type Notice = {
  event: AlertEventName | 'test'
  subject: string
  state: 'firing' | 'resolved' | 'test'
  message: string
}

const pending = new Set<Promise<unknown>>()

/** Wait for background deliveries (tests and shutdown). */
export async function settle() {
  while (pending.size) await Promise.allSettled([...pending])
}

const icon = { firing: '🔴', resolved: '✅', test: '🔔' } as const
const stateWord = { firing: 'Alert', resolved: 'Resolved', test: 'Test' } as const

async function sendEmail(to: string, notice: Notice) {
  const config = smtpConfig()
  if (!config) throw new Error('SMTP is not configured (SMTP_HOST and SMTP_FROM)')
  const subject = `[RootAdmin] ${stateWord[notice.state]}: ${notice.message}`.slice(0, 200)
  const text = [
    notice.message,
    '',
    `Event: ${notice.event}`,
    `Subject: ${notice.subject}`,
    `State: ${notice.state}`,
    `Time: ${new Date().toISOString()}`,
    '',
    'Sent by RootAdmin. Change alert rules on the Monitoring page.',
  ].join('\n')
  await sendMail(config, to, subject, text)
}

/** Send one notice to one channel. Returns an error message, or null when delivered. */
export async function deliver(channel: AlertChannel, notice: Notice): Promise<string | null> {
  if (channel.kind === 'email') {
    let failure: string | null = null
    try {
      await sendEmail(channel.revealTarget(), notice)
    } catch (e) {
      failure = (e as Error).message.slice(0, 300)
    }
    channel.merge(
      failure ? { lastError: failure } : { lastError: null, lastSentAt: DateTime.now() }
    )
    await channel.save()
    return failure
  }
  const text = `${icon[notice.state]} ${notice.message}`
  let body: string
  const headers: Record<string, string> = { 'Content-Type': 'application/json' }
  if (channel.kind === 'slack') body = JSON.stringify({ text })
  else if (channel.kind === 'discord') body = JSON.stringify({ content: text.slice(0, 1900) })
  else {
    body = JSON.stringify({ ...notice, at: new Date().toISOString() })
    const secret = channel.revealSecret()
    if (secret) {
      headers['X-RootAdmin-Signature'] =
        `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`
    }
    headers['X-RootAdmin-Event'] = notice.event
  }
  let error: string | null = null
  try {
    const res = await safeRequest(channel.revealTarget(), {
      method: 'POST',
      headers,
      body,
      timeoutMs: 10_000,
      maxBytes: 4096,
    })
    if (res.status < 200 || res.status >= 300) error = `HTTP ${res.status}`
  } catch (e) {
    error = (e as Error).message.slice(0, 300)
  }
  channel.merge(error ? { lastError: error } : { lastError: null, lastSentAt: DateTime.now() })
  await channel.save()
  return error
}

async function send(rule: AlertRule | null, channel: AlertChannel, notice: Notice) {
  const record = await AlertEvent.create({
    ruleId: rule?.id ?? null,
    event: notice.event,
    subject: notice.subject,
    state: notice.state,
    message: notice.message.slice(0, 1000),
    delivered: false,
    at: DateTime.now(),
  })
  const error = await deliver(channel, notice)
  record.merge({ delivered: !error, error })
  await record.save()
  return error
}

function background(work: Promise<unknown>) {
  const p = work
    .catch((error) => logger.warn({ err: error }, 'alert delivery failed'))
    .finally(() => pending.delete(p))
  pending.add(p)
}

/**
 * Runbooks listening to a rule (M14). Imported lazily: runbooks start
 * operations, and operations import this module.
 */
async function startRunbooks(
  ruleId: string,
  event: string,
  subject: string,
  serverId: string | null,
  message: string
) {
  const { contextFromAlert, onAlert } = await import('#services/runbooks')
  await onAlert(ruleId, contextFromAlert(event, subject, serverId, message))
}

/** Rules for an event that apply to a server (rules without a server apply to all). */
async function rulesFor(event: AlertEventName, serverId: string | null) {
  const rules = await AlertRule.query().where('event', event).where('enabled', true)
  return rules.filter((r) => !r.serverId || r.serverId === serverId)
}

/**
 * Report the current state of a stateful event for a subject. Notifies only
 * when it changes. `check` decides per rule (thresholds differ per rule).
 */
export async function report(
  event: AlertEventName,
  subject: string,
  serverId: string | null,
  check: (rule: AlertRule) => { firing: boolean; message: string } | null
) {
  for (const rule of await rulesFor(event, serverId)) {
    const verdict = check(rule)
    if (!verdict) continue
    const state = await AlertState.query()
      .where('rule_id', rule.id)
      .where('subject', subject)
      .first()
    const wasFiring = !!state?.firing
    if (verdict.firing === wasFiring) continue
    // Nothing to resolve if it never fired.
    if (!state && !verdict.firing) continue
    if (state) {
      state.merge({ firing: verdict.firing, changedAt: DateTime.now() })
      await state.save()
    } else {
      await AlertState.create({ ruleId: rule.id, subject, firing: true, changedAt: DateTime.now() })
    }
    if (verdict.firing) await startRunbooks(rule.id, event, subject, serverId, verdict.message)
    const channel = await AlertChannel.find(rule.channelId)
    if (!channel?.enabled) continue
    const notice: Notice = {
      event,
      subject,
      state: verdict.firing ? 'firing' : 'resolved',
      message: verdict.message,
    }
    background(send(rule, channel, notice))
  }
}

/** Report a one-off event, such as a failed deploy. */
export async function emit(
  event: AlertEventName,
  subject: string,
  serverId: string | null,
  message: string
) {
  try {
    // Plugins (M18) that subscribed get it too, whatever the alert rules say.
    const { deliverEvent } = await import('#services/plugins')
    deliverEvent(event, { subject, serverId, state: 'firing', message })
    for (const rule of await rulesFor(event, serverId)) {
      await startRunbooks(rule.id, event, subject, serverId, message)
      const channel = await AlertChannel.find(rule.channelId)
      if (!channel?.enabled) continue
      background(send(rule, channel, { event, subject, state: 'firing', message }))
    }
  } catch (error) {
    logger.warn({ err: error, event }, 'could not emit alert')
  }
}

/** Send a test message now and wait for the answer. */
export function sendTest(channel: AlertChannel) {
  return send(null, channel, {
    event: 'test',
    subject: `channel:${channel.id}`,
    state: 'test',
    message: `Test alert from RootAdmin to "${channel.name}". If you see this, alerts work.`,
  })
}
