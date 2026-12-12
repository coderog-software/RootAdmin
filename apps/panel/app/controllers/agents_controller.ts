import { randomBytes } from 'node:crypto'
import { DateTime } from 'luxon'
import User from '#models/user'
import { grantableScopes, scopes } from '#app/access'
import { agentValidator, tokenValidator } from '#validators/user'
import { presentToken } from '#controllers/settings/tokens_controller'
import type { HttpContext } from '@adonisjs/core/http'
import env from '#start/env'
import { audit } from '#services/audit_log'

/**
 * AI agents are principals of their own: they never sign in to the UI,
 * they act only through scoped API tokens, and an agent's role caps its scopes.
 * Budgets and approval rules attach here in M14.
 */
export default class AgentsController {
  async index(ctx: HttpContext) {
    const { inertia, auth } = ctx
    const me = auth.getUserOrFail()
    const agents = await User.query().where('kind', 'agent').orderBy('id', 'desc')
    return inertia.render('agents/index', {
      agents: await Promise.all(
        agents.map(async (a) => {
          const tokens = await User.accessTokens.all(a)
          return {
            id: a.id,
            name: a.fullName,
            description: a.description,
            role: a.role,
            disabled: a.disabledAt !== null,
            createdAt: a.createdAt.toISO()!,
            tokens: tokens.map(presentToken),
            grantable: grantableScopes(a.role).filter((s) => grantableScopes(me.role).includes(s)),
          }
        })
      ),
      scopes,
      mcpUrl: new URL('/mcp', env.get('APP_URL')).toString(),
    })
  }

  async store(ctx: HttpContext) {
    const { request, response, session } = ctx
    const { name, description, role } = await request.validateUsing(agentValidator)
    const agent = await User.create({
      kind: 'agent',
      role,
      fullName: name,
      description: description ?? null,
      // Agents have no usable password: the random value is never stored or shown.
      email: `agent-${randomBytes(8).toString('hex')}@agents.rootadmin.invalid`,
      password: randomBytes(32).toString('base64url'),
    })
    await audit(ctx, 'agent.created', { target: `user:${agent.id}`, meta: { name, role } })
    session.flash('success', `Agent "${name}" created. Give it a token to connect.`)
    return response.redirect().back()
  }

  async issueToken(ctx: HttpContext) {
    const { auth, params, request, response, session } = ctx
    const me = auth.getUserOrFail()
    const agent = await User.query()
      .where('id', params.id)
      .where('kind', 'agent')
      .whereNull('disabled_at')
      .firstOrFail()
    const { name, scopes: wanted, expiresInDays } = await request.validateUsing(tokenValidator)
    const allowed = grantableScopes(agent.role).filter((s) => grantableScopes(me.role).includes(s))
    if (wanted.some((s) => !allowed.includes(s))) return response.forbidden()
    const token = await User.accessTokens.create(agent, wanted, {
      name,
      expiresIn: `${expiresInDays} days`,
    })
    await audit(ctx, 'agent.token_created', {
      target: `user:${agent.id}`,
      meta: { name, scopes: wanted, expiresInDays },
    })
    session.flash('newToken', token.value!.release())
    session.flash('success', 'Agent token created. Copy it now: it will not be shown again.')
    return response.redirect().back()
  }

  async revokeToken(ctx: HttpContext) {
    const { params, response, session } = ctx
    const agent = await User.query().where('id', params.id).where('kind', 'agent').firstOrFail()
    await User.accessTokens.delete(agent, params.tokenId)
    await audit(ctx, 'agent.token_revoked', {
      target: `token:${params.tokenId}`,
      meta: { agent: agent.id },
    })
    session.flash('success', 'Token revoked')
    return response.redirect().back()
  }

  async toggleDisabled(ctx: HttpContext) {
    const { params, response, session } = ctx
    const agent = await User.query().where('id', params.id).where('kind', 'agent').firstOrFail()
    agent.disabledAt = agent.disabledAt ? null : DateTime.now()
    await agent.save()
    if (agent.disabledAt) {
      for (const t of await User.accessTokens.all(agent))
        await User.accessTokens.delete(agent, t.identifier)
    }
    await audit(ctx, agent.disabledAt ? 'agent.disabled' : 'agent.enabled', {
      target: `user:${agent.id}`,
    })
    session.flash(
      'success',
      agent.disabledAt ? 'Agent disabled and its tokens revoked' : 'Agent enabled'
    )
    return response.redirect().back()
  }
}
