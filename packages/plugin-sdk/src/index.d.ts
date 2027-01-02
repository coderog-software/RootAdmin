import type http from 'node:http'

export declare const PROTOCOL: 1

export interface Field {
  name: string
  label: string
  type: 'text' | 'boolean' | 'select' | 'server' | 'json'
  options?: string[]
  help?: string
  optional?: boolean
  sensitive?: boolean
}
export interface Actor {
  kind: string
  name: string | null
  role: string
  via: string
}
export interface OperationContext {
  operationId: string
  actor: Actor
  api: Api
}
export interface OperationSpec {
  title: string
  description?: string
  risk?: 'low' | 'medium' | 'high'
  minRole?: 'member' | 'admin'
  fields?: Field[]
  timeoutSeconds?: number
  run: (input: Record<string, any>, ctx: OperationContext) => unknown
}
export interface PluginEvent {
  event: string
  subject: string
  state: string
  message: string
  at: string
  serverId?: string | null
}
export interface PluginSpec {
  id: string
  name: string
  version: string
  description?: string
  scopes?: string[]
  operations?: Record<string, OperationSpec>
  events?: Record<string, (event: PluginEvent, ctx: { api: Api }) => unknown>
  stateFile?: string
  setupCode?: string
  log?: (line: string) => void
}
export interface Pairing {
  pluginId: string
  secret: string
  token: string
  panelUrl: string
}

export declare function sign(secret: string, path: string, body: string, now?: number): string
export declare function verify(
  secret: string,
  path: string,
  body: string,
  header: string | undefined,
  now?: number
): string | null
export declare function manifestOf(spec: PluginSpec): Record<string, unknown>

export declare class Api {
  constructor(pairing: () => Pairing | null, f?: typeof fetch)
  fetch: typeof fetch
  request(method: string, path: string, body?: unknown): Promise<any>
  run(name: string, input?: Record<string, unknown>, wait?: number): Promise<any>
}

export declare function createPlugin(spec: PluginSpec): {
  manifest: Record<string, unknown>
  handler: http.RequestListener
  api: Api
  readonly connected: boolean
  listen(port: number, host?: string): Promise<http.Server>
}
