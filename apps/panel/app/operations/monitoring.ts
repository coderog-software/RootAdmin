import vine from '@vinejs/vine'
import AlertChannel from '#models/alert_channel'
import AlertRule from '#models/alert_rule'
import Server from '#models/server'
import UptimeCheck from '#models/uptime_check'
import { defineOperation } from '#app/operations/registry'
import {
  ALERT_EVENTS,
  CHANNEL_KINDS,
  EVENT_NAMES,
  channelUrl,
  sendTest,
  type AlertEventName,
  type ChannelKind,
} from '#services/alerts'
import { normalizeHttpUrl } from '#services/safe_http'
import { runCheck } from '#services/uptime'

/** Uptime checks and alerts (M11). */

const httpUrl = vine.createRule((value, _options, field) => {
  if (typeof value !== 'string' || !normalizeHttpUrl(value)) {
    field.report(
      'The {{ field }} must be an http:// or https:// URL without a username or password',
      'httpUrl',
      field
    )
  }
})

defineOperation({
  name: 'monitor.check.set',
  version: 1,
  title: 'Add or change an uptime check',
  description:
    'Requests a URL on an interval. 2xx and 3xx are up; two failures in a row mark it down and fire "Uptime check fails" alerts.',
  scope: 'monitoring:write',
  minRole: 'member',
  risk: 'low',
  input: vine.create({
    name: vine.string().trim().minLength(2).maxLength(80),
    url: vine.string().trim().maxLength(500).use(httpUrl()),
    intervalSeconds: vine.number().withoutDecimals().min(60).max(3600).optional(),
    checkId: vine.string().uuid().optional(),
  }),
  fields: [
    { name: 'name', label: 'Name', type: 'text', help: 'e.g. Shop homepage' },
    { name: 'url', label: 'URL', type: 'text', help: 'e.g. https://shop.example.com/health' },
    {
      name: 'intervalSeconds',
      label: 'Every (seconds)',
      type: 'text',
      optional: true,
      help: '60 to 3600. Default 60.',
    },
  ],
  idempotent: true,
  maxAttempts: 1,
  async run(input: { name: string; url: string; intervalSeconds?: number; checkId?: string }, ctx) {
    const existing = input.checkId ? await UptimeCheck.find(input.checkId) : null
    if (input.checkId && !existing) throw new Error('Uptime check not found')
    const check = existing ?? new UptimeCheck()
    check.merge({
      name: input.name,
      url: normalizeHttpUrl(input.url)!,
      intervalSeconds: input.intervalSeconds ?? existing?.intervalSeconds ?? 60,
      enabled: true,
      ...(existing ? {} : { createdById: ctx.actor.id, status: 'unknown', failures: 0 }),
    })
    await check.save()
    // Check once straight away so the page shows a status.
    const first = await runCheck(check)
    return { checkId: check.id, up: first.ok, latencyMs: first.latencyMs, error: first.error }
  },
})

defineOperation({
  name: 'monitor.check.remove',
  version: 1,
  title: 'Remove an uptime check',
  description: 'Stops checking the URL and deletes its history.',
  scope: 'monitoring:write',
  minRole: 'member',
  risk: 'low',
  input: vine.create({ checkId: vine.string().uuid() }),
  fields: [{ name: 'checkId', label: 'Check id', type: 'text' }],
  idempotent: true,
  async run(input: { checkId: string }) {
    const check = await UptimeCheck.find(input.checkId)
    if (check) await check.delete()
    return { removed: !!check }
  },
})

defineOperation({
  name: 'alert.channel.set',
  version: 1,
  title: 'Add an alert channel',
  description:
    'Where alerts go: a Slack or Discord incoming webhook, any https endpoint (signed with HMAC-SHA256), or an email address (needs SMTP settings). The URL or address is stored encrypted.',
  scope: 'monitoring:write',
  minRole: 'admin',
  risk: 'medium',
  input: vine.create({
    name: vine.string().trim().minLength(2).maxLength(80),
    kind: vine.enum(CHANNEL_KINDS),
    url: vine.string().trim().maxLength(500),
  }),
  fields: [
    { name: 'name', label: 'Name', type: 'text', help: 'e.g. #ops on Slack' },
    { name: 'kind', label: 'Type', type: 'select', options: CHANNEL_KINDS },
    {
      name: 'url',
      label: 'Webhook URL or email address',
      type: 'text',
      sensitive: true,
      help: 'Slack: https://hooks.slack.com/services/… Discord: https://discord.com/api/webhooks/… Email: ops@example.com',
    },
  ],
  idempotent: false,
  maxAttempts: 1,
  async run(input: { name: string; kind: ChannelKind; url: string }) {
    const url = channelUrl(input.kind, input.url)
    if (typeof url !== 'string') throw new Error(url.error)
    const channel = new AlertChannel()
    channel.merge({ name: input.name, kind: input.kind, enabled: true })
    channel.setTarget(url)
    if (input.kind === 'webhook') channel.rotateSecret()
    await channel.save()
    return { channelId: channel.id, kind: channel.kind }
  },
})

defineOperation({
  name: 'alert.channel.remove',
  version: 1,
  title: 'Remove an alert channel',
  description: 'Deletes the channel and every rule that sends to it.',
  scope: 'monitoring:write',
  minRole: 'admin',
  risk: 'medium',
  input: vine.create({ channelId: vine.string().uuid() }),
  fields: [{ name: 'channelId', label: 'Channel id', type: 'text' }],
  idempotent: true,
  async run(input: { channelId: string }) {
    const channel = await AlertChannel.find(input.channelId)
    if (channel) await channel.delete()
    return { removed: !!channel }
  },
})

defineOperation({
  name: 'alert.channel.test',
  version: 1,
  title: 'Send a test alert',
  description: 'Sends a test message to the channel and reports whether it arrived.',
  scope: 'monitoring:write',
  minRole: 'member',
  risk: 'low',
  input: vine.create({ channelId: vine.string().uuid() }),
  fields: [{ name: 'channelId', label: 'Channel id', type: 'text' }],
  idempotent: false,
  maxAttempts: 1,
  async run(input: { channelId: string }) {
    const channel = await AlertChannel.find(input.channelId)
    if (!channel) throw new Error('Channel not found')
    const error = await sendTest(channel)
    if (error) throw new Error(`Not delivered: ${error}`)
    return { delivered: true, channel: channel.name }
  },
})

defineOperation({
  name: 'alert.rule.set',
  version: 1,
  title: 'Add or change an alert rule',
  description:
    'Sends an alert to a channel when something happens: a server stops reporting or runs hot, an uptime check fails, or a deploy or cron job fails.',
  scope: 'monitoring:write',
  minRole: 'member',
  risk: 'low',
  input: vine.create({
    name: vine.string().trim().minLength(2).maxLength(80),
    event: vine.enum(EVENT_NAMES),
    channelId: vine.string().uuid(),
    serverId: vine.string().uuid().optional(),
    threshold: vine.number().withoutDecimals().min(1).max(100).optional(),
    ruleId: vine.string().uuid().optional(),
  }),
  fields: [
    { name: 'name', label: 'Name', type: 'text' },
    { name: 'event', label: 'When', type: 'select', options: EVENT_NAMES },
    { name: 'channelId', label: 'Channel id', type: 'text' },
    {
      name: 'threshold',
      label: 'Threshold (%)',
      type: 'text',
      optional: true,
      help: 'For CPU, memory and disk. Default 90.',
    },
  ],
  idempotent: true,
  maxAttempts: 1,
  async run(input: {
    name: string
    event: AlertEventName
    channelId: string
    serverId?: string
    threshold?: number
    ruleId?: string
  }) {
    const channel = await AlertChannel.find(input.channelId)
    if (!channel) throw new Error('Channel not found')
    if (input.serverId && !(await Server.find(input.serverId))) {
      throw new Error('Server not found')
    }
    const existing = input.ruleId ? await AlertRule.find(input.ruleId) : null
    if (input.ruleId && !existing) throw new Error('Rule not found')
    const rule = existing ?? new AlertRule()
    rule.merge({
      name: input.name,
      event: input.event,
      channelId: channel.id,
      serverId: input.serverId ?? null,
      threshold: ALERT_EVENTS[input.event].threshold ? (input.threshold ?? 90) : null,
      enabled: true,
    })
    await rule.save()
    return { ruleId: rule.id, event: rule.event, channel: channel.name }
  },
})

defineOperation({
  name: 'alert.rule.remove',
  version: 1,
  title: 'Remove an alert rule',
  description: 'Stops this alert. Past alerts stay in the history.',
  scope: 'monitoring:write',
  minRole: 'member',
  risk: 'low',
  input: vine.create({ ruleId: vine.string().uuid() }),
  fields: [{ name: 'ruleId', label: 'Rule id', type: 'text' }],
  idempotent: true,
  async run(input: { ruleId: string }) {
    const rule = await AlertRule.find(input.ruleId)
    if (rule) await rule.delete()
    return { removed: !!rule }
  },
})
