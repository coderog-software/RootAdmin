import { randomUUID } from 'node:crypto'
import encryption from '@adonisjs/core/services/encryption'
import { beforeCreate } from '@adonisjs/lucid/orm'
import { McpServerSchema } from '#database/schema'
import type { RemoteTool } from '#services/mcp_client'

export default class McpServer extends McpServerSchema {
  static table = 'mcp_servers'
  static selfAssignPrimaryKey = true

  @beforeCreate()
  static assignId(row: McpServer) {
    row.id ??= randomUUID()
    row.tools ??= '[]'
    row.approved ??= '{}'
  }

  setToken(token: string | null) {
    this.token = token ? encryption.encrypt(token) : null
  }

  revealToken(): string | null {
    return this.token ? encryption.decrypt<string>(this.token) : null
  }

  get toolList(): RemoteTool[] {
    return JSON.parse(this.tools ?? '[]') as RemoteTool[]
  }

  get approvedTools(): Record<string, string> {
    return JSON.parse(this.approved ?? '{}') as Record<string, string>
  }

  /** Tools that may be called now: server on, tool on and unchanged. */
  static async callable() {
    const servers = await McpServer.query().where('enabled', true).orderBy('name')
    return servers.flatMap((s) =>
      s.toolList
        .filter((t) => s.toolState(t) === 'on')
        .map((t) => ({
          serverId: s.id,
          server: s.name,
          tool: t.name,
          description: t.description,
          inputSchema: t.inputSchema,
        }))
    )
  }

  /** On, and its definition is still exactly what an admin reviewed. */
  toolState(tool: RemoteTool): 'on' | 'off' | 'changed' {
    const hash = this.approvedTools[tool.name]
    if (!hash) return 'off'
    return hash === tool.hash ? 'on' : 'changed'
  }
}
