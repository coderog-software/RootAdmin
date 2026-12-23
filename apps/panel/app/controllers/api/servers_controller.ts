import Server from '#models/server'
import type { HttpContext } from '@adonisjs/core/http'

const present = (s: Server) => ({
  id: s.id,
  name: s.name,
  status: s.status,
  hostname: s.hostname,
  os: s.os,
  arch: s.arch,
  kernel: s.kernel,
  agentVersion: s.agentVersion,
  metrics: s.metrics ? JSON.parse(s.metrics) : null,
  lastSeenAt: s.lastSeenAt?.toISO() ?? null,
  enrolledAt: s.enrolledAt?.toISO() ?? null,
})

/** GET /api/v1/servers and /api/v1/servers/:id (servers:read). */
export default class ApiServersController {
  async index() {
    const rows = await Server.query().orderBy('name')
    return { data: rows.map(present) }
  }

  async show({ params, response }: HttpContext) {
    const server = await Server.find(params.id)
    if (!server) return response.notFound({ error: 'Server not found' })
    return { data: present(server) }
  }
}
