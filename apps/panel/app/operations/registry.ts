import type { VineValidator } from '@vinejs/vine'
import type { Role, Scope } from '#app/access'
import type { Actor } from '#services/actor'

export const risks = ['low', 'medium', 'high', 'critical'] as const
export type Risk = (typeof risks)[number]

/** Describes one input field so the UI (and later MCP) can render a form. */
export interface FieldSpec {
  name: string
  label: string
  /** `server` renders a picker of enrolled servers; `json` takes a JSON object. */
  type: 'boolean' | 'text' | 'select' | 'server' | 'json'
  options?: readonly string[]
  help?: string
  sensitive?: boolean
  /** Not required. Fields are required unless marked optional. */
  optional?: boolean
}

export interface RunContext {
  operationId: string
  attempt: number
  actor: Actor
  /** Aborted when this panel process shuts down. */
  signal: AbortSignal
}

export interface OperationDefinition<Input = any, Result = any> {
  /** Stable id, `area.verb`. Never reuse a name for a different action. */
  name: string
  version: number
  title: string
  description: string
  /** Token scope needed when requested through the API or MCP. */
  scope: Scope
  /** Lowest role that may request it. */
  minRole: Role
  risk: Risk
  input: VineValidator<any, any>
  fields: FieldSpec[]
  /** Safe to run twice. Only idempotent operations are retried or resumed after a crash. */
  idempotent: boolean
  maxAttempts?: number
  timeoutMs?: number
  /**
   * Extra checks on who may request this input, run at request time (the
   * role and token scopes are only known then). Returns why it is refused.
   */
  authorize?(input: Input, actor: Actor): string | null
  /**
   * Changes the input before it is hashed and stored, for values that must
   * not be kept even encrypted, such as a password that becomes a hash.
   */
  prepare?(input: Input): Promise<Input>
  run(input: Input, ctx: RunContext): Promise<Result>
}

const registry = new Map<string, OperationDefinition>()

export function defineOperation<I, R>(def: OperationDefinition<I, R>): OperationDefinition<I, R> {
  if (!/^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/.test(def.name)) {
    throw new Error(`Invalid operation name "${def.name}"`)
  }
  if (registry.has(def.name)) throw new Error(`Operation "${def.name}" is already registered`)
  registry.set(def.name, def)
  return def
}

/** Plugins (M18) add and remove their operations at run time; nothing else may. */
export function unregisterOperation(name: string) {
  if (!name.startsWith('plugin.')) throw new Error('Only plugin operations can be removed')
  registry.delete(name)
}

export const operations = {
  get: (name: string) => registry.get(name),
  all: () => [...registry.values()],
}

/** Public description of an operation, for the catalog in the UI and API. */
export function describe(def: OperationDefinition) {
  return {
    name: def.name,
    version: def.version,
    title: def.title,
    description: def.description,
    scope: def.scope,
    minRole: def.minRole,
    risk: def.risk,
    idempotent: def.idempotent,
    fields: def.fields.map((f) => ({
      name: f.name,
      label: f.label,
      type: f.type,
      options: f.options ? [...f.options] : null,
      help: f.help ?? null,
      sensitive: f.sensitive ?? false,
      optional: f.optional ?? false,
    })),
    inputSchema: inputSchema(def),
  }
}

/** JSON Schema (2020-12) for an operation's input, for the API and MCP tools. */
export function inputSchema(def: OperationDefinition) {
  const properties: Record<string, Record<string, string | string[]>> = {}
  for (const f of def.fields) {
    const p: Record<string, string | string[]> = { description: f.help ?? f.label }
    if (f.type === 'boolean') p.type = 'boolean'
    else if (f.type === 'json') p.type = 'object'
    else if (f.type === 'server') {
      p.type = 'string'
      p.format = 'uuid'
      p.description = 'Server id (see the servers list)'
    } else {
      p.type = 'string'
      if (f.options) p.enum = [...f.options]
    }
    properties[f.name] = p
  }
  return {
    type: 'object',
    properties,
    required: def.fields.filter((f) => !f.optional).map((f) => f.name),
    additionalProperties: false,
  }
}
