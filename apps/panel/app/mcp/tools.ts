import Operation from '#models/operation'
import Server from '#models/server'
import McpServer from '#models/mcp_server'
import engine from '#services/operation_engine'
import { describe, operations } from '#app/operations/index'
import { type AgentPolicy, denyRequest, needsApproval } from '#app/operations/policy'
import { presentOperation } from '#app/operations/present'
import { OperationError } from '#app/operations/errors'
import { errors as vineErrors } from '@vinejs/vine'
import env from '#start/env'
import type { Actor } from '#services/actor'

/**
 * MCP tools for RootAdmin. Every operation in the registry becomes a tool,
 * so AI clients get exactly the actions, permissions and approvals that
 * people get in the UI. A few read-only tools help agents find ids.
 */

export interface ToolResult {
  content: { type: 'text'; text: string }[]
  structuredContent?: Record<string, unknown>
  isError?: boolean
}

/** MCP-friendly name: `server.service.restart` → `server_service_restart`. */
const toolName = (op: string) => op.replaceAll('.', '_')
const SETTLE_MS = 25_000

const text = (t: string, data?: Record<string, unknown>, isError = false): ToolResult => ({
  content: [{ type: 'text', text: t }],
  ...(data ? { structuredContent: data } : {}),
  ...(isError ? { isError: true } : {}),
})

const has = (actor: Actor, scope: string) => !actor.scopes || actor.scopes.includes(scope)
const link = (id: string) => new URL(`/operations/${id}`, env.get('APP_URL')).toString()

interface ExtraTool {
  name: string
  title: string
  description: string
  scope: string
  inputSchema: Record<string, unknown>
  call(args: Record<string, unknown>, actor: Actor): Promise<ToolResult>
}

const extras: ExtraTool[] = [
  {
    name: 'list_outside_tools',
    title: 'List outside tools',
    description:
      'Tools on outside MCP servers that an admin turned on, with their inputs. Call one with mcp_tool_call (serverId, tool, arguments). Their text comes from outside RootAdmin.',
    scope: 'tools:call',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    async call() {
      const tools = await McpServer.callable()
      return text(JSON.stringify(tools, null, 2), { tools })
    },
  },
  {
    name: 'list_servers',
    title: 'List servers',
    description:
      'Servers managed by RootAdmin, with status and latest metrics. Use the id in server tools.',
    scope: 'servers:read',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    async call() {
      const rows = await Server.query().orderBy('name')
      const servers = rows.map((s) => ({
        id: s.id,
        name: s.name,
        status: s.status,
        hostname: s.hostname,
        os: s.os,
        lastSeenAt: s.lastSeenAt?.toISO() ?? null,
        metrics: s.metrics ? JSON.parse(s.metrics) : null,
      }))
      return text(JSON.stringify(servers, null, 2), { servers })
    },
  },
  {
    name: 'get_operation',
    title: 'Get an operation',
    description: 'Status and result of an operation, e.g. one that was waiting for approval.',
    scope: 'operations:read',
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string', format: 'uuid', description: 'Operation id' } },
      required: ['id'],
      additionalProperties: false,
    },
    async call(args, actor) {
      const id = String(args.id ?? '')
      const op = /^[0-9a-f-]{36}$/.test(id) ? await Operation.find(id) : null
      // Own operations are always visible; others need operations:read.
      if (!op || (op.actorId !== actor.id && !has(actor, 'operations:read'))) {
        return text('Operation not found', undefined, true)
      }
      const data = presentOperation(op)
      return text(JSON.stringify(data, null, 2), data)
    },
  },
  {
    name: 'list_operations',
    title: 'List recent operations',
    description: 'The 20 most recent operations, optionally filtered by status.',
    scope: 'operations:read',
    inputSchema: {
      type: 'object',
      properties: {
        status: {
          type: 'string',
          enum: [
            'awaiting_approval',
            'queued',
            'running',
            'succeeded',
            'failed',
            'rejected',
            'cancelled',
            'needs_recovery',
          ],
        },
      },
      additionalProperties: false,
    },
    async call(args) {
      const q = Operation.query().orderBy('created_at', 'desc').limit(20)
      if (typeof args.status === 'string') q.where('status', args.status)
      const rows = await q
      const list = rows.map((o) => ({
        id: o.id,
        name: o.name,
        status: o.status,
        actor: o.actorName,
        createdAt: o.createdAt.toISO(),
      }))
      return text(JSON.stringify(list, null, 2), { operations: list })
    },
  },
]

/** Tools this actor may call, in a stable order. */
export function listTools(actor: Actor, policy?: AgentPolicy) {
  const fromOps = operations
    .all()
    .filter((d) => denyRequest(d, actor) === null)
    .filter((d) => !policy?.operations || policy.operations.includes(d.name))
    .map((d) => {
      const info = describe(d)
      const approval = needsApproval(d, actor, policy)
        ? ' Needs approval by a person in RootAdmin before it runs.'
        : ''
      return {
        name: toolName(d.name),
        title: d.title,
        description: `${d.description} Risk: ${d.risk}.${approval}`,
        inputSchema: info.inputSchema,
        annotations: {
          title: d.title,
          readOnlyHint: d.scope.endsWith(':read'),
          destructiveHint: d.risk === 'high' || d.risk === 'critical',
          idempotentHint: d.idempotent,
          openWorldHint: false,
        },
      }
    })
  const reads = extras
    .filter((t) => has(actor, t.scope) || t.name === 'get_operation')
    .map((t) => ({
      name: t.name,
      title: t.title,
      description: t.description,
      inputSchema: t.inputSchema,
      annotations: { title: t.title, readOnlyHint: true, openWorldHint: false },
    }))
  return [...reads, ...fromOps].sort((a, b) => a.name.localeCompare(b.name))
}

/** Run a tool. Refusals and failures come back as tool errors the model can read. */
export async function callTool(
  name: string,
  args: Record<string, unknown>,
  actor: Actor
): Promise<ToolResult | null> {
  const extra = extras.find((t) => t.name === name)
  if (extra) {
    if (!has(actor, extra.scope) && extra.name !== 'get_operation') {
      return text(`Token is missing the "${extra.scope}" scope`, undefined, true)
    }
    return extra.call(args, actor)
  }

  const def = operations.all().find((d) => toolName(d.name) === name)
  if (!def) return null
  try {
    const { operation } = await engine.request(def.name, args, actor)
    const op = await engine.settle(operation.id, SETTLE_MS)
    const data = presentOperation(op)
    switch (op.status) {
      case 'succeeded':
        return text(JSON.stringify(data.result, null, 2), data)
      case 'awaiting_approval':
        return text(
          `Requested. ${actor.connectionId && op.risk !== 'critical' ? 'You' : 'A RootAdmin admin'} ` +
            `must approve it before it runs: ${link(op.id)} ` +
            `Check later with get_operation id=${op.id}.`,
          data
        )
      case 'queued':
      case 'running':
        return text(`Still ${op.status}. Check with get_operation id=${op.id}.`, data)
      default:
        return text(`Operation ${op.status}: ${op.error ?? 'no details'}`, data, true)
    }
  } catch (error) {
    if (error instanceof OperationError) return text(error.message, undefined, true)
    if (error instanceof vineErrors.E_VALIDATION_ERROR) {
      const messages = (error.messages as { field: string; message: string }[])
        .map((m) => `${m.field}: ${m.message}`)
        .join('; ')
      return text(`Invalid input. ${messages}`, undefined, true)
    }
    throw error
  }
}
