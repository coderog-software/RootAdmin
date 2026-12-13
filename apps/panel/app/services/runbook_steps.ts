/**
 * Runbook step helpers (M14) with no imports from the operation engine, so
 * operation definitions can use them without an import cycle.
 */

export const TRIGGERS = ['manual', 'schedule', 'alert'] as const
export type Trigger = (typeof TRIGGERS)[number]

/** Values a step input may refer to as {{name}}, filled from what started the run. */
export const PLACEHOLDERS = [
  'serverId',
  'projectId',
  'addonId',
  'checkId',
  'event',
  'subject',
  'message',
] as const
export type Placeholder = (typeof PLACEHOLDERS)[number]
export type RunContext = Partial<Record<Placeholder, string>> & { by?: string }

export const MAX_STEPS = 20
const PATTERN = /\{\{\s*([a-zA-Z]+)\s*\}\}/g

/** Names used in a step's input that are not placeholders we know. */
export function unknownPlaceholders(input: unknown): string[] {
  const out = new Set<string>()
  const walk = (v: unknown) => {
    if (typeof v === 'string') {
      for (const m of v.matchAll(PATTERN)) {
        if (!(PLACEHOLDERS as readonly string[]).includes(m[1])) out.add(m[1])
      }
    } else if (Array.isArray(v)) v.forEach(walk)
    else if (v && typeof v === 'object') Object.values(v).forEach(walk)
  }
  walk(input)
  return [...out]
}

/** Replace {{name}} in every string of `input`. A missing value is an error. */
export function fill(input: unknown, ctx: RunContext): unknown {
  if (typeof input === 'string') {
    return input.replace(PATTERN, (_m, name: string) => {
      const value = ctx[name as Placeholder]
      if (value === undefined) throw new Error(`Nothing to fill {{${name}}} with for this run`)
      return value
    })
  }
  if (Array.isArray(input)) return input.map((v) => fill(v, ctx))
  if (input && typeof input === 'object') {
    return Object.fromEntries(Object.entries(input).map(([k, v]) => [k, fill(v, ctx)]))
  }
  return input
}

/** What an alert subject such as "project:<id>" tells a run. */
export function contextFromAlert(
  event: string,
  subject: string,
  serverId: string | null,
  message: string
): RunContext {
  const ctx: RunContext = { event, subject, message: message.slice(0, 500) }
  if (serverId) ctx.serverId = serverId
  const [kind, id] = subject.split(':', 2)
  if (id) {
    if (kind === 'server') ctx.serverId = id
    if (kind === 'project') ctx.projectId = id
    if (kind === 'addon') ctx.addonId = id
    if (kind === 'check') ctx.checkId = id
  }
  return ctx
}
