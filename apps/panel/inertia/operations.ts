export type Json = string | number | boolean | null | Json[] | { [key: string]: Json }

/** Shapes the operations pages receive. Mirrors app/operations/present.ts. */
export type OperationView = {
  id: string
  name: string
  version: number
  status: string
  risk: string
  input: Record<string, Json>
  result: Json
  error: string | null
  actor: { id: number | null; kind: string; name: string | null }
  via: string
  fromApp: boolean
  requiresApproval: boolean
  decidedAt: string | null
  decisionNote: string | null
  attempts: number
  maxAttempts: number
  runAfter: string | null
  createdAt: string
  startedAt: string | null
  finishedAt: string | null
}

export type FieldSpec = {
  name: string
  label: string
  type: 'boolean' | 'text' | 'select' | 'server' | 'json'
  options: string[] | null
  help: string | null
  sensitive: boolean
  optional: boolean
}

export type CatalogEntry = {
  name: string
  title: string
  description: string
  scope: string
  minRole: string
  risk: string
  idempotent: boolean
  fields: FieldSpec[]
}

export const when = (iso: string | number | null) =>
  iso === null
    ? ''
    : new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'medium' })

export const viaLabel: Record<string, string> = {
  ui: 'Web UI',
  api: 'API',
  mcp: 'MCP',
  cli: 'CLI',
  system: 'System',
}
