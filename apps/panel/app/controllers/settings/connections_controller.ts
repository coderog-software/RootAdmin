import type { HttpContext } from '@adonisjs/core/http'
import { hasRole } from '#app/access'
import OauthConnection from '#models/oauth_connection'
import User from '#models/user'
import { audit } from '#services/audit_log'
import { disconnect, resourceUrl } from '#services/oauth'

/** Apps connected over MCP (ADR 0052). Everyone sees their own; admins see and end all. */
export default class ConnectionsController {
  async index({ inertia, auth }: HttpContext) {
    const me = auth.getUserOrFail()
    const query = OauthConnection.query()
      .whereNotNull('activated_at')
      .whereNull('revoked_at')
      .orderBy('created_at', 'desc')
      .limit(200)
    if (!hasRole(me.role, 'admin')) query.where('user_id', me.id)
    const rows = await query
    const people = await User.query().whereIn('id', [...new Set(rows.map((r) => r.userId))])
    const names = new Map(people.map((u) => [u.id, u.fullName ?? u.email]))
    return inertia.render('settings/connections', {
      mcpUrl: resourceUrl(),
      connections: rows.map((c) => ({
        id: c.id,
        app: c.clientName,
        publisher: new URL(c.clientId).hostname,
        level: c.level,
        person: names.get(c.userId) ?? null,
        mine: c.userId === me.id,
        createdAt: c.createdAt.toISO()!,
        lastUsedAt: c.lastUsedAt?.toISO() ?? null,
      })),
    })
  }

  async destroy(ctx: HttpContext) {
    const { auth, params, response, session } = ctx
    const me = auth.getUserOrFail()
    const c = await OauthConnection.query().where('id', params.id).whereNull('revoked_at').first()
    if (!c || (c.userId !== me.id && !hasRole(me.role, 'admin'))) return response.notFound()
    await disconnect(c)
    await audit(ctx, 'mcp.connection.ended', {
      target: `connection:${c.id}`,
      meta: { app: c.clientName },
    })
    session.flash('success', `${c.clientName} is disconnected`)
    return response.redirect().back()
  }
}
