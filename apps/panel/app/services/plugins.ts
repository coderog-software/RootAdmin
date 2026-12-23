import { randomUUID } from 'node:crypto'
import { createHmac } from 'node:crypto'
import vine from '@vinejs/vine'
import { DateTime } from 'luxon'
import logger from '@adonisjs/core/services/logger'
import Plugin from '#models/plugin'
import { grantableScopes, type Scope } from '#app/access'
import {
  defineOperation,
  operations,
  unregisterOperation,
  type FieldSpec,
  type Risk,
} from '#app/operations/registry'
import { canonicalJson, sha256 } from '#services/canonical'
import { normalizeHttpUrl, safeRequest } from '#services/safe_http'
import { ALERT_EVENTS, EVENT_NAMES } from '#services/alerts'

/**
 * Plugins (M18, ADR 0039). A plugin is an outside HTTP service. The panel
 * reads its manifest, pairs with it once (setup code), and from then on
 * calls it with signed requests: its operations become ordinary operations
 * (`plugin.<id>.<name>`, so roles, approvals, MCP and the audit trail apply)
 * and it receives the events it subscribed to. It acts on RootAdmin only
 * through its own AI-agent user and token. No plugin code runs in the panel.
 */

export const PROTOCOL = 1
const MAX_MANIFEST = 256 * 1024
const MAX_REPLY = 256 * 1024
const ID = /^[a-z][a-z0-9_]{1,30}$/
const OP = /^[a-z][a-z0-9_]{0,40}$/
const FIELD = /^[a-zA-Z][a-zA-Z0-9_]{0,40}$/
const FIELD_TYPES = ['text', 'boolean', 'select', 'server', 'json'] as const
const RISKS: Risk[] = ['low', 'medium', 'high']

export interface PluginOperation {
  name: string
  title: string
  description: string
  risk: Risk
  minRole: 'member' | 'admin'
  fields: FieldSpec[]
  timeoutSeconds: number
}

export interface PluginManifest {
  protocol: number
  id: string
  name: string
  version: string
  description: string
  scopes: Scope[]
  operations: PluginOperation[]
  events: string[]
}

const str = (v: unknown, max: number, what: string) => {
  if (typeof v !== 'string' || v.length > max)
    throw new Error(`Manifest: ${what} must be text up to ${max} characters`)
  return v
}

/** One-off events (a failed deploy, a suspension) reach plugins; threshold alerts don't. */
export const PLUGIN_EVENTS = () => EVENT_NAMES.filter((e) => !ALERT_EVENTS[e].stateful) as string[]

/** Checks a manifest strictly; anything unexpected is refused, not ignored. */
export function parseManifest(raw: unknown): PluginManifest {
  const m = raw as Record<string, any>
  if (!m || typeof m !== 'object') throw new Error('Manifest: not a JSON object')
  if (m.protocol !== PROTOCOL) throw new Error(`Manifest: protocol ${PROTOCOL} only`)
  if (typeof m.id !== 'string' || !ID.test(m.id)) throw new Error('Manifest: bad id')
  const member = grantableScopes('member')
  const scopes = Array.isArray(m.scopes) ? m.scopes : []
  for (const s of scopes) {
    if (!member.includes(s)) throw new Error(`Manifest: plugins may not ask for the "${s}" scope`)
  }
  const events = Array.isArray(m.events) ? m.events : []
  for (const e of events) {
    if (!PLUGIN_EVENTS().includes(e))
      throw new Error(`Manifest: plugins can't get the event "${e}"`)
  }
  const ops = Array.isArray(m.operations) ? m.operations : []
  if (ops.length > 50) throw new Error('Manifest: at most 50 operations')
  const seen = new Set<string>()
  const operationsList = ops.map((o: any): PluginOperation => {
    if (typeof o?.name !== 'string' || !OP.test(o.name) || seen.has(o.name)) {
      throw new Error('Manifest: operation names are unique, a-z, 0-9 and _')
    }
    seen.add(o.name)
    const risk = o.risk ?? 'medium'
    if (!RISKS.includes(risk)) throw new Error(`Manifest: ${o.name}: risk is low, medium or high`)
    const minRole = o.minRole ?? 'member'
    if (minRole !== 'member' && minRole !== 'admin') {
      throw new Error(`Manifest: ${o.name}: minRole is member or admin`)
    }
    const fields = Array.isArray(o.fields) ? o.fields : []
    if (fields.length > 30) throw new Error(`Manifest: ${o.name}: at most 30 fields`)
    const names = new Set<string>()
    const cleanFields = fields.map((f: any): FieldSpec => {
      if (typeof f?.name !== 'string' || !FIELD.test(f.name) || names.has(f.name)) {
        throw new Error(`Manifest: ${o.name}: bad field name`)
      }
      names.add(f.name)
      if (!FIELD_TYPES.includes(f.type)) throw new Error(`Manifest: ${o.name}.${f.name}: bad type`)
      const field: FieldSpec = {
        name: f.name,
        label: str(f.label ?? f.name, 80, 'label'),
        type: f.type,
        optional: f.optional === true,
        sensitive: f.sensitive === true,
      }
      if (f.help !== undefined) field.help = str(f.help, 300, 'help')
      if (f.type === 'select') {
        if (!Array.isArray(f.options) || !f.options.length || f.options.length > 50) {
          throw new Error(`Manifest: ${o.name}.${f.name}: select needs 1-50 options`)
        }
        field.options = f.options.map((x: unknown) => str(x, 80, 'option'))
      }
      return field
    })
    const timeout = Number(o.timeoutSeconds ?? 60)
    return {
      name: o.name,
      title: str(o.title, 100, 'title'),
      description: str(o.description ?? '', 1000, 'description'),
      risk,
      minRole,
      fields: cleanFields,
      timeoutSeconds: Math.max(1, Math.min(600, Number.isFinite(timeout) ? timeout : 60)),
    }
  })
  return {
    protocol: PROTOCOL,
    id: m.id,
    name: str(m.name, 80, 'name'),
    version: str(m.version, 40, 'version'),
    description: str(m.description ?? '', 1000, 'description'),
    scopes,
    operations: operationsList,
    events,
  }
}

export const manifestHash = (m: PluginManifest) => sha256(canonicalJson(m))

/** The plugin's base URL: https, or http too when the admin allowed a private address. */
export function checkPluginUrl(value: string, privateOk: boolean): string {
  const url = normalizeHttpUrl(value.trim(), { httpsOnly: !privateOk })
  if (!url) throw new Error(privateOk ? 'Use an http(s) URL' : 'Use an https:// URL')
  return url.replace(/\/+$/, '')
}

/** Reads the manifest at `<url>/rootadmin-plugin.json`. */
export async function fetchManifest(url: string, privateOk: boolean) {
  const res = await safeRequest(`${url}/rootadmin-plugin.json`, {
    headers: { Accept: 'application/json' },
    timeoutMs: 15_000,
    maxBytes: MAX_MANIFEST,
    privateOk,
  })
  if (res.status !== 200) throw new Error(`The plugin answered ${res.status} for its manifest`)
  if (res.truncated) throw new Error('The manifest is too large')
  let raw: unknown
  try {
    raw = JSON.parse(res.body)
  } catch {
    throw new Error('The manifest is not JSON')
  }
  return parseManifest(raw)
}

/** `t=<unix>,v1=<hex HMAC-SHA256 of "t.path.body">`: the same as the SDK's sign(). */
export function signature(
  secret: string,
  path: string,
  body: string,
  now = Math.floor(Date.now() / 1000)
) {
  const mac = createHmac('sha256', secret).update(`${now}.${path}.${body}`).digest('hex')
  return `t=${now},v1=${mac}`
}

/** A signed POST to the plugin. Answers the parsed JSON reply. */
export async function callPlugin(
  plugin: Plugin,
  path: string,
  payload: unknown,
  timeoutMs: number
) {
  const body = JSON.stringify(payload)
  const res = await safeRequest(`${plugin.url}${path}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Accept': 'application/json',
      'X-RootAdmin-Plugin': plugin.id,
      'X-RootAdmin-Delivery': randomUUID(),
      'X-RootAdmin-Signature': signature(plugin.revealSecret(), path, body),
    },
    body,
    timeoutMs,
    maxBytes: MAX_REPLY,
    privateOk: plugin.privateOk,
  })
  let data: any = null
  try {
    data = JSON.parse(res.body)
  } catch {}
  plugin.lastCalledAt = DateTime.now()
  if (res.status !== 200) {
    const why =
      typeof data?.error === 'string' ? data.error.slice(0, 500) : `answered ${res.status}`
    plugin.lastError = why
    await plugin.save()
    throw new Error(`Plugin ${plugin.slug}: ${why}`)
  }
  if (res.truncated || data === null) {
    plugin.lastError = 'The reply was too large or not JSON'
    await plugin.save()
    throw new Error(`Plugin ${plugin.slug}: the reply was too large or not JSON`)
  }
  plugin.lastError = null
  await plugin.save()
  return data
}

export const operationName = (slug: string, op: string) => `plugin.${slug}.${op}`

/** A vine validator for a plugin operation's fields. */
function validatorFor(fields: FieldSpec[]) {
  const shape: Record<string, any> = {}
  for (const f of fields) {
    let v: any
    if (f.type === 'boolean') v = vine.boolean()
    else if (f.type === 'select') v = vine.enum(f.options as string[])
    else if (f.type === 'server') v = vine.string().uuid()
    else if (f.type === 'json') v = vine.any()
    else v = vine.string().trim().maxLength(10_000)
    shape[f.name] = f.optional ? v.optional() : v
  }
  return vine.create(vine.object(shape))
}

/** Adds the plugin's approved operations to the registry (or re-adds them after a change). */
export function registerPlugin(plugin: Plugin) {
  unregisterPlugin(plugin.slug)
  if (!plugin.enabled) return
  const m = plugin.approved
  for (const op of m.operations) {
    defineOperation({
      name: operationName(plugin.slug, op.name),
      version: 1,
      title: `${m.name}: ${op.title}`,
      description: `${op.description}${op.description ? ' ' : ''}(Runs in the "${m.name}" plugin.)`,
      scope: 'tools:call',
      minRole: op.minRole,
      risk: op.risk,
      input: validatorFor(op.fields),
      fields: op.fields,
      idempotent: false,
      maxAttempts: 1,
      timeoutMs: op.timeoutSeconds * 1000 + 5000,
      async run(input: Record<string, unknown>, ctx) {
        const fresh = await Plugin.findBy('slug', plugin.slug)
        if (!fresh || !fresh.enabled) throw new Error('That plugin is turned off')
        const reply = await callPlugin(
          fresh,
          `/operations/${op.name}`,
          {
            operation: { id: ctx.operationId, name: operationName(plugin.slug, op.name) },
            input,
            actor: {
              kind: ctx.actor.kind,
              name: ctx.actor.name,
              role: ctx.actor.role,
              via: ctx.actor.via,
            },
          },
          op.timeoutSeconds * 1000
        )
        return reply.result ?? null
      },
    })
  }
}

export function unregisterPlugin(slug: string) {
  for (const def of operations.all()) {
    if (def.name.startsWith(`plugin.${slug}.`)) unregisterOperation(def.name)
  }
}

const loaded = new Map<string, string>()

/**
 * Makes the registry match the plugins table: at boot, after each change,
 * and every 30 seconds so that other panels sharing the database (ADR 0029)
 * pick up an install, an approval or a removal too.
 */
export async function syncPlugins() {
  try {
    const rows = await Plugin.all()
    const now = new Map(rows.map((p) => [p.slug, `${p.manifestHash}:${p.enabled}`]))
    for (const slug of loaded.keys()) {
      if (!now.has(slug)) {
        unregisterPlugin(slug)
        loaded.delete(slug)
      }
    }
    for (const p of rows) {
      if (loaded.get(p.slug) === now.get(p.slug)) continue
      registerPlugin(p)
      loaded.set(p.slug, now.get(p.slug)!)
    }
  } catch (error) {
    logger.warn({ err: error }, 'could not load plugins')
  }
}

let timer: NodeJS.Timeout | null = null
export function startPluginSync() {
  void syncPlugins()
  timer ??= setInterval(() => void syncPlugins(), 30_000)
  timer.unref()
}
export function stopPluginSync() {
  if (timer) clearInterval(timer)
  timer = null
}

/** Sends an event to the plugins that subscribed to it, in the background. */
export function deliverEvent(event: string, notice: Record<string, unknown>) {
  void (async () => {
    const rows = await Plugin.query().where('enabled', true)
    for (const p of rows) {
      if (!p.approved.events.includes(event)) continue
      await callPlugin(
        p,
        '/events',
        { ...notice, event, at: new Date().toISOString() },
        10_000
      ).catch((error) =>
        logger.warn({ err: error, plugin: p.slug, event }, 'plugin event not delivered')
      )
    }
  })().catch((error) => logger.warn({ err: error }, 'plugin events failed'))
}
