import { canonicalJson, sha256 } from '#services/canonical'
import { normalizeHttpUrl, safeRequest } from '#services/safe_http'
import env from '#start/env'

/**
 * A small MCP client (M14) for outside tools, over Streamable HTTP and
 * written against the spec without the SDK, like our MCP server (ADR 0007).
 * Requests go through safe_http, so private addresses are refused unless the
 * admin allowed them, redirects are not followed and replies are capped.
 */

export const CLIENT_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26'] as const
const CLIENT_INFO = { name: 'rootadmin', title: 'CodeROG RootAdmin', version: '0.6.0' }
const MAX_BYTES = 1024 * 1024
const MAX_TOOLS = 200
const MAX_PAGES = 10
const TOOL_NAME = /^[A-Za-z0-9_.\-/]{1,128}$/
export const OUTPUT_LIMIT = 16 * 1024

export interface RemoteTool {
  name: string
  title: string | null
  description: string
  inputSchema: Record<string, unknown>
  /** Fingerprint of what the admin reviewed: name, title, description and schema. */
  hash: string
}

export interface ToolOutput {
  text: string
  structured: Record<string, unknown> | null
  isError: boolean
}

/** https, or http too when private addresses are allowed (for local servers). */
export function checkServerUrl(value: string): string | { error: string } {
  const local = env.get('MONITOR_ALLOW_PRIVATE') === true
  const url = normalizeHttpUrl(value, { httpsOnly: !local })
  if (!url) {
    return { error: local ? 'Use an http(s) URL without a password' : 'Use an https:// URL' }
  }
  return url
}

export const toolHash = (t: Omit<RemoteTool, 'hash'>) =>
  sha256(
    canonicalJson({
      name: t.name,
      title: t.title,
      description: t.description,
      inputSchema: t.inputSchema,
    })
  )

/** The JSON-RPC reply to request `id` in a JSON or SSE body. */
export function parseReply(contentType: string, body: string, id: number) {
  const messages: any[] = []
  if (contentType.includes('text/event-stream')) {
    for (const event of body.split(/\r?\n\r?\n/)) {
      const data = event
        .split(/\r?\n/)
        .filter((l) => l.startsWith('data:'))
        .map((l) => l.slice(5).replace(/^ /, ''))
        .join('\n')
      if (!data) continue
      try {
        messages.push(JSON.parse(data))
      } catch {
        // Not JSON: skip it.
      }
    }
  } else {
    try {
      const parsed = JSON.parse(body)
      messages.push(...(Array.isArray(parsed) ? parsed : [parsed]))
    } catch {
      throw new Error('The server did not reply with JSON')
    }
  }
  const reply = messages.find(
    (m) => m && m.jsonrpc === '2.0' && m.id === id && ('result' in m || 'error' in m)
  )
  if (!reply) throw new Error('The server did not answer the request')
  if (reply.error) {
    throw new Error(`The server refused: ${String(reply.error.message ?? 'error').slice(0, 300)}`)
  }
  return reply.result as Record<string, any>
}

/** One conversation with an MCP server: initialize, some requests, close. */
export class McpSession {
  #nextId = 1
  #sessionId: string | null = null
  #version: string | null = null
  serverName: string | null = null

  constructor(
    private url: string,
    private token: string | null
  ) {}

  #headers() {
    const h: Record<string, string> = {
      'Content-Type': 'application/json',
      'Accept': 'application/json, text/event-stream',
      'User-Agent': 'RootAdmin-MCP/1',
    }
    if (this.token) h.Authorization = `Bearer ${this.token}`
    if (this.#version) h['MCP-Protocol-Version'] = this.#version
    if (this.#sessionId) h['Mcp-Session-Id'] = this.#sessionId
    return h
  }

  async #post(message: Record<string, unknown>, timeoutMs: number) {
    const res = await safeRequest(this.url, {
      method: 'POST',
      headers: this.#headers(),
      body: JSON.stringify({ jsonrpc: '2.0', ...message }),
      timeoutMs,
      maxBytes: MAX_BYTES,
    })
    if (res.status === 401 || res.status === 403) {
      throw new Error(`The server refused the credentials (HTTP ${res.status})`)
    }
    if (res.status >= 300 && res.status < 400) {
      throw new Error(`The server redirected (HTTP ${res.status}); use the final URL`)
    }
    if (res.truncated) throw new Error('The reply was larger than 1 MB')
    return res
  }

  async request(method: string, params: Record<string, unknown>, timeoutMs = 15_000) {
    const id = this.#nextId++
    const res = await this.#post({ id, method, params }, timeoutMs)
    const type = String(res.headers['content-type'] ?? '')
    if (res.status >= 400 && !type.includes('json')) {
      throw new Error(`The server answered HTTP ${res.status}`)
    }
    return parseReply(type, res.body, id)
  }

  /** Initialize, keeping the session id the server hands out, if any. */
  async start() {
    const id = this.#nextId++
    const res = await this.#post(
      {
        id,
        method: 'initialize',
        params: { protocolVersion: CLIENT_VERSIONS[0], capabilities: {}, clientInfo: CLIENT_INFO },
      },
      15_000
    )
    const sid = res.headers['mcp-session-id']
    if (typeof sid === 'string' && /^[\x21-\x7E]{1,200}$/.test(sid)) this.#sessionId = sid
    const result = parseReply(String(res.headers['content-type'] ?? ''), res.body, id)
    const version = String(result.protocolVersion ?? '')
    if (!(CLIENT_VERSIONS as readonly string[]).includes(version)) {
      throw new Error(`Unsupported MCP version ${version.slice(0, 20) || '(none)'}`)
    }
    if (!result.capabilities?.tools) throw new Error('This server offers no tools')
    this.#version = version
    this.serverName = String(result.serverInfo?.name ?? '').slice(0, 100) || null
    await this.#post({ method: 'notifications/initialized' }, 10_000)
    return this
  }

  async listTools(): Promise<RemoteTool[]> {
    const tools: RemoteTool[] = []
    let cursor: string | undefined
    for (let page = 0; page < MAX_PAGES; page++) {
      const result = await this.request('tools/list', cursor ? { cursor } : {})
      for (const raw of Array.isArray(result.tools) ? result.tools : []) {
        const name = String(raw?.name ?? '')
        if (!TOOL_NAME.test(name) || tools.some((t) => t.name === name)) continue
        const schema =
          raw.inputSchema && typeof raw.inputSchema === 'object' && !Array.isArray(raw.inputSchema)
            ? raw.inputSchema
            : { type: 'object' }
        if (JSON.stringify(schema).length > 16_384) continue
        const tool = {
          name,
          title: raw.title ? String(raw.title).slice(0, 120) : null,
          description: String(raw.description ?? '').slice(0, 2000),
          inputSchema: schema as Record<string, unknown>,
        }
        tools.push({ ...tool, hash: toolHash(tool) })
        if (tools.length >= MAX_TOOLS) return tools
      }
      cursor = typeof result.nextCursor === 'string' ? result.nextCursor : undefined
      if (!cursor) break
    }
    return tools
  }

  async callTool(name: string, args: Record<string, unknown>): Promise<ToolOutput> {
    const result = await this.request('tools/call', { name, arguments: args }, 60_000)
    const parts: string[] = []
    for (const c of Array.isArray(result.content) ? result.content : []) {
      if (c?.type === 'text') parts.push(String(c.text ?? ''))
      else parts.push(`[${String(c?.type ?? 'content')}]`)
    }
    let text = parts.join('\n')
    if (text.length > OUTPUT_LIMIT) text = `${text.slice(0, OUTPUT_LIMIT)}\n[cut at 16 KB]`
    const s = result.structuredContent
    const structured =
      s && typeof s === 'object' && !Array.isArray(s) && JSON.stringify(s).length <= OUTPUT_LIMIT
        ? (s as Record<string, unknown>)
        : null
    return { text, structured, isError: result.isError === true }
  }

  /** End the session, if the server keeps one. Best effort. */
  async close() {
    if (!this.#sessionId) return
    await safeRequest(this.url, {
      method: 'DELETE',
      headers: this.#headers(),
      timeoutMs: 5000,
    }).catch(() => {})
  }
}

/** Open a session, run `fn`, always close. */
export async function withSession<T>(
  url: string,
  token: string | null,
  fn: (s: McpSession) => Promise<T>
) {
  const session = await new McpSession(url, token).start()
  try {
    return await fn(session)
  } finally {
    await session.close()
  }
}
