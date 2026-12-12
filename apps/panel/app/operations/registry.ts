import type { VineValidator } from '@vinejs/vine'
import type { Role, Scope } from '#app/access'
import type { Actor } from '#services/actor'

export const risks = ['low', 'medium', 'high', 'critical'] as const
export type Risk = (typeof risks)[number]

/** Describes one input field so the UI (and later MCP) can render a form. */
export interface FieldSpec {
  name: string
  label: string
  /** `server` renders a picker of enrolled servers. */
  type: 'boolean' | 'text' | 'select' | 'server'
  options?: readonly string[]
  help?: string
  sensitive?: boolean
}

export interface RunContext {
  operationId: string
  attempt: number
  actor: Actor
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
    })),
  }
}
