import env from '#start/env'
import AgentPolicy from '#models/agent_policy'
import { type Actor, actorFromUser } from '#services/actor'
import { actorFromConnection, isConnectionToken, resourceMetadataUrl } from '#services/oauth'
import { callTool, listTools } from '#app/mcp/tools'
import type { HttpContext } from '@adonisjs/core/http'

/**
 * MCP server over Streamable HTTP, written against the spec without the SDK
 * (which would add over a dozen dependencies). Stateless: no sessions, JSON
 * responses only. Speaks both the stateless 2026-07-28 revision and the
 * initialize-based revisions that most clients still use.
 */

const MODERN = ['2026-07-28']
const LEGACY = ['2025-11-25', '2025-06-18', '2025-03-26']
const SERVER_INFO = { name: 'rootadmin', title: 'CodeROG RootAdmin', version: '0.5.0' }
const INSTRUCTIONS =
  'Manage servers and operations in CodeROG RootAdmin. Every action is an audited operation; ' +
  'high-risk actions wait for a person to approve them in RootAdmin. ' +
  'Use list_servers to find server ids.'

type Id = string | number | null
interface RpcRequest {
  jsonrpc: '2.0'
  id?: Id
  method: string
  params?: Record<string, any>
}

const err = (id: Id, code: number, message: string, data?: unknown) => ({
  jsonrpc: '2.0' as const,
  id,
  error: { code, message, ...(data === undefined ? {} : { data }) },
})

/** Decode the `=?base64?...?=` sentinel used in Mcp-Name. */
function decodeHeader(v: string) {
  const m = /^=\?base64\?([A-Za-z0-9+/=]*)\?=$/.exec(v)
  return m ? Buffer.from(m[1], 'base64').toString('utf8') : v
}

export default class McpController {
  /** GET and DELETE belonged to sessions and standalone streams; neither is offered. */
  async notAllowed({ response }: HttpContext) {
    response.header('Allow', 'POST')
    return response.methodNotAllowed(err(null, -32000, 'Method not allowed: use POST'))
  }

  async handle(ctx: HttpContext) {
    const { request, response, auth } = ctx

    // DNS-rebinding protection: browsers send Origin; it must be the panel itself.
    const origin = request.header('origin')
    if (origin && origin !== new URL(env.get('APP_URL')).origin) {
      return response.forbidden(err(null, -32000, 'Origin not allowed'))
    }

    // A connected app's token (ADR 0052), or an API token of a person or agent.
    const bearer = /^Bearer +(\S+)$/i.exec(request.header('authorization') ?? '')?.[1] ?? null
    let actor: Actor | null = null
    if (bearer && isConnectionToken(bearer)) {
      actor = await actorFromConnection(bearer, request.ip())
    } else if (bearer && (await auth.use('api').check())) {
      const user = auth.use('api').user!
      if (user.disabledAt !== null || user.isTenant) {
        return response.forbidden(err(null, -32000, 'This account cannot use MCP'))
      }
      actor = actorFromUser(user, 'mcp', request.ip())
    }
    if (!actor) {
      // Tells the client where to sign in (RFC 9728).
      response.header(
        'WWW-Authenticate',
        `Bearer resource_metadata="${resourceMetadataUrl()}"` +
          (bearer ? ', error="invalid_token"' : '')
      )
      return response.unauthorized(err(null, -32000, 'Sign in to RootAdmin or send an API token'))
    }

    const msg = request.body() as RpcRequest
    if (!msg || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string' || Array.isArray(msg)) {
      return response.badRequest(err(null, -32600, 'Invalid JSON-RPC request'))
    }
    const id: Id = msg.id ?? null
    const isNotification = msg.id === undefined
    const params = msg.params ?? {}

    // Which era is this client? Modern clients put the version in _meta and the header.
    const headerVersion = request.header('mcp-protocol-version')
    const metaVersion = params._meta?.['io.modelcontextprotocol/protocolVersion']
    const modern = metaVersion !== undefined || (headerVersion && MODERN.includes(headerVersion))

    if (modern) {
      const version = metaVersion ?? headerVersion
      if (!MODERN.includes(version) && !LEGACY.includes(version)) {
        return response.badRequest(
          err(id, -32022, 'Unsupported protocol version', {
            supported: [...MODERN, ...LEGACY],
            requested: String(version),
          })
        )
      }
      const mismatch =
        (headerVersion && metaVersion && headerVersion !== metaVersion) ||
        request.header('mcp-method') !== msg.method ||
        (['tools/call', 'resources/read', 'prompts/get'].includes(msg.method) &&
          decodeHeader(request.header('mcp-name') ?? '') !==
            String(params.name ?? params.uri ?? ''))
      if (mismatch) {
        return response.badRequest(
          err(
            id,
            -32020,
            'Header mismatch: MCP-Protocol-Version, Mcp-Method and Mcp-Name must match the body'
          )
        )
      }
    }

    if (isNotification) return response.status(202).send('')

    const ok = (result: Record<string, unknown>, cacheable = false) => ({
      jsonrpc: '2.0' as const,
      id,
      result: modern
        ? {
            resultType: 'complete',
            ...result,
            ...(cacheable ? { ttlMs: 60_000, cacheScope: 'private' } : {}),
            _meta: { 'io.modelcontextprotocol/serverInfo': SERVER_INFO },
          }
        : result,
    })

    switch (msg.method) {
      case 'server/discover':
        return ok(
          {
            supportedVersions: [...MODERN, ...LEGACY],
            capabilities: { tools: {} },
            instructions: INSTRUCTIONS,
          },
          true
        )

      case 'initialize': {
        const wanted = String(params.protocolVersion ?? '')
        return ok({
          protocolVersion: LEGACY.includes(wanted) ? wanted : LEGACY[0],
          capabilities: { tools: { listChanged: false } },
          serverInfo: SERVER_INFO,
          instructions: INSTRUCTIONS,
        })
      }

      case 'ping':
        return ok({})

      case 'tools/list':
        return ok(
          {
            tools: listTools(
              actor,
              actor.kind === 'agent' && actor.id !== null
                ? await AgentPolicy.for(actor.id)
                : undefined
            ),
          },
          true
        )

      case 'tools/call': {
        const name = String(params.name ?? '')
        const args = params.arguments ?? {}
        if (typeof args !== 'object' || Array.isArray(args)) {
          return err(id, -32602, "Invalid params for tools/call: 'arguments' must be an object")
        }
        const result = await callTool(name, args, actor)
        if (!result) return err(id, -32602, `Unknown tool: ${name}`)
        return ok({ ...result })
      }

      default:
        return modern
          ? response.notFound(err(id, -32601, `Method not found: ${msg.method}`))
          : err(id, -32601, `Method not found: ${msg.method}`)
    }
  }
}
