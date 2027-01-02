import McpServer from '#models/mcp_server'
import Operation from '#models/operation'
import type { Json } from '#app/operations/present'
import type { HttpContext } from '@adonisjs/core/http'

/** Outside MCP servers and their tools (M14 part 3). Admins only. */
export default class McpServersController {
  async index(ctx: HttpContext) {
    const servers = await McpServer.query().orderBy('name')
    const calls = await Operation.query()
      .where('name', 'mcp.tool.call')
      .orderBy('created_at', 'desc')
      .limit(20)
    const names = new Map(servers.map((s) => [s.id, s.name]))

    return ctx.inertia.render('mcp_servers/index', {
      servers: servers.map((s) => ({
        id: s.id,
        name: s.name,
        url: s.url,
        enabled: s.enabled,
        hasToken: !!s.token,
        serverName: s.serverName,
        lastSyncedAt: s.lastSyncedAt?.toISO() ?? null,
        lastError: s.lastError,
        tools: s.toolList.map((t) => ({
          name: t.name,
          title: t.title,
          description: t.description,
          inputSchema: t.inputSchema as Record<string, Json>,
          state: s.toolState(t),
        })),
      })),
      calls: calls.map((op) => {
        const input = JSON.parse(op.input) as { serverId?: string; tool?: string }
        return {
          id: op.id,
          server: names.get(input.serverId ?? '') ?? 'Removed server',
          tool: String(input.tool ?? ''),
          status: op.status,
          actor: op.actorName,
          createdAt: op.createdAt.toISO()!,
        }
      }),
    })
  }
}
