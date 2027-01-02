import vine, { errors as vineErrors } from '@vinejs/vine'
import { DateTime } from 'luxon'
import type { HttpContext } from '@adonisjs/core/http'
import CopilotConversation from '#models/copilot_conversation'
import CopilotMessage from '#models/copilot_message'
import CopilotPlan from '#models/copilot_plan'
import Operation from '#models/operation'
import engine from '#services/operation_engine'
import { actorFrom } from '#services/actor'
import { audit } from '#services/audit_log'
import { chat, CopilotError } from '#services/copilot/agent'
import { copilotConfig, publicConfig } from '#services/copilot/config'
import { OperationError } from '#app/operations/errors'
import { operations, describe } from '#app/operations/index'
import { denyRequest } from '#app/operations/policy'
import type { Block } from '#services/copilot/types'

const chatValidator = vine.create({
  conversationId: vine.string().uuid().nullable().optional(),
  text: vine.string().trim().minLength(1).maxLength(4000),
  page: vine
    .object({
      label: vine.string().trim().maxLength(120),
      path: vine
        .string()
        .trim()
        .maxLength(200)
        .regex(/^\/[A-Za-z0-9/_.-]*$/),
    })
    .nullable()
    .optional(),
})

// One turn at a time per person, and a ceiling per 10 minutes: every turn
// costs money at the provider.
const busy = new Set<number>()
const recent = new Map<number, number[]>()
const PER_10_MIN = 30

function allow(userId: number) {
  const now = Date.now()
  const times = (recent.get(userId) ?? []).filter((t) => now - t < 600_000)
  if (times.length >= PER_10_MIN) return false
  times.push(now)
  recent.set(userId, times)
  return true
}

/** What the drawer shows: text, the tools used, errors. Tool output stays server-side. */
function presentMessage(m: CopilotMessage) {
  const blocks = m.blocks
  if (m.role === 'user' && blocks.every((b) => b.type === 'tool_result')) {
    const failed = blocks.filter((b) => b.type === 'tool_result' && b.isError).length
    // Plans proposed in this round, so the drawer shows each card where it was made.
    const plans = blocks.flatMap((b) => {
      if (b.type !== 'tool_result' || b.isError) return []
      try {
        const out = JSON.parse(b.content) as { planId?: unknown }
        return typeof out.planId === 'string' ? [out.planId] : []
      } catch {
        return []
      }
    })
    return {
      id: m.id,
      role: 'tools' as const,
      text: '',
      tools: [],
      failed,
      plans,
      at: m.createdAt.toISO()!,
    }
  }
  const text = blocks
    .flatMap((b: Block) => (b.type === 'text' ? [b.text] : []))
    .join('\n\n')
    .replace(/^\[I'm on the page "[^"]*" \([^)]*\)\.\]\n/, '')
  const tools = blocks.flatMap((b: Block) => (b.type === 'tool_use' ? [b.name] : []))
  return {
    id: m.id,
    role: m.role as 'user' | 'assistant',
    text,
    tools,
    failed: 0,
    plans: [] as string[],
    at: m.createdAt.toISO()!,
  }
}

function presentPlan(p: CopilotPlan) {
  const def = operations.all().find((d) => d.name === p.operation)
  return {
    id: p.id,
    operation: p.operation,
    title: def?.title ?? p.operation,
    risk: def?.risk ?? 'medium',
    summary: p.summary,
    changes: p.changes
      ? (JSON.parse(p.changes) as { label: string; before: string | null; after: string }[])
      : [],
    status: p.status,
    operationId: p.operationId,
    createdAt: p.createdAt.toISO()!,
  }
}

async function conversationFor(ctx: HttpContext, id: string) {
  const user = ctx.auth.getUserOrFail()
  return CopilotConversation.query().where('id', id).where('user_id', user.id).first()
}

async function noteDecision(plan: CopilotPlan, text: string) {
  const m = new CopilotMessage()
  m.merge({
    conversationId: plan.conversationId,
    role: 'user',
    content: JSON.stringify([{ type: 'text', text }]),
    createdAt: DateTime.now(),
  })
  await m.save()
}

/** The AI copilot (M13): JSON endpoints behind the assistant drawer. */
export default class CopilotController {
  async state(ctx: HttpContext) {
    const user = ctx.auth.getUserOrFail()
    const cfg = await copilotConfig()
    const conversations = await CopilotConversation.query()
      .where('user_id', user.id)
      .orderBy('updated_at', 'desc')
      .orderBy('created_at', 'desc')
      .limit(20)
    return {
      enabled: cfg.enabled,
      provider: cfg.provider,
      model: cfg.model,
      conversations: conversations.map((c) => ({
        id: c.id,
        title: c.title,
        updatedAt: (c.updatedAt ?? c.createdAt).toISO(),
      })),
    }
  }

  async show(ctx: HttpContext) {
    const conversation = await conversationFor(ctx, ctx.params.id)
    if (!conversation) return ctx.response.notFound({ error: 'Conversation not found' })
    const messages = await CopilotMessage.query()
      .where('conversation_id', conversation.id)
      .orderBy('id', 'asc')
    const plans = await CopilotPlan.query()
      .where('conversation_id', conversation.id)
      .orderBy('created_at', 'asc')
    return {
      id: conversation.id,
      title: conversation.title,
      messages: messages.map(presentMessage),
      plans: plans.map(presentPlan),
    }
  }

  async chat(ctx: HttpContext) {
    const user = ctx.auth.getUserOrFail()
    let input
    try {
      input = await ctx.request.validateUsing(chatValidator)
    } catch (error) {
      if (error instanceof vineErrors.E_VALIDATION_ERROR)
        return ctx.response.unprocessableEntity({
          error: 'Write a message (up to 4000 characters)',
        })
      throw error
    }
    if (busy.has(user.id)) return ctx.response.conflict({ error: 'The copilot is still answering' })
    if (!allow(user.id))
      return ctx.response.tooManyRequests({ error: 'Too many messages; wait a few minutes' })
    busy.add(user.id)
    try {
      const { conversation, added } = await chat(
        user,
        input.conversationId ?? null,
        input.text,
        input.page ?? null
      )
      const plans = await CopilotPlan.query()
        .where('conversation_id', conversation.id)
        .orderBy('created_at', 'asc')
      return {
        conversationId: conversation.id,
        title: conversation.title,
        messages: added.map(presentMessage),
        plans: plans.map(presentPlan),
      }
    } catch (error) {
      if (error instanceof CopilotError) return ctx.response.badRequest({ error: error.message })
      throw error
    } finally {
      busy.delete(user.id)
    }
  }

  /** Run a proposed change as the person who approves it. */
  async approve(ctx: HttpContext) {
    const user = ctx.auth.getUserOrFail()
    const plan = await CopilotPlan.query()
      .where('id', ctx.params.id)
      .where('user_id', user.id)
      .first()
    if (!plan) return ctx.response.notFound({ error: 'Plan not found' })
    if (plan.status !== 'pending')
      return ctx.response.conflict({ error: `This plan was already ${plan.status}` })
    if (plan.createdAt < DateTime.now().minus({ hours: 24 })) {
      plan.merge({ status: 'expired', decidedAt: DateTime.now() })
      await plan.save()
      return ctx.response.conflict({ error: 'This plan is more than a day old; ask again' })
    }
    const actor = actorFrom(ctx)
    const def = operations.all().find((d) => d.name === plan.operation)
    const denied = def ? denyRequest(def, actor) : 'Unknown action'
    if (denied) return ctx.response.forbidden({ error: denied })
    // Claim the plan first, so a double click cannot run it twice.
    const claimed = await CopilotPlan.query()
      .where('id', plan.id)
      .where('status', 'pending')
      .update({ status: 'approved', decided_at: DateTime.now().toSQL() })
    if (!(Number(Array.isArray(claimed) ? claimed[0] : claimed) > 0)) {
      return ctx.response.conflict({ error: 'This plan was already decided' })
    }
    try {
      const { operation } = await engine.request(plan.operation, plan.revealInput(), actor)
      plan.merge({ status: 'approved', operationId: operation.id, decidedAt: DateTime.now() })
      await plan.save()
      await audit(ctx, 'copilot.plan.approved', {
        target: `operation:${operation.id}`,
        meta: { plan: plan.id, operation: plan.operation },
      })
      await noteDecision(
        plan,
        `[I approved the proposed ${plan.operation}; it is operation ${operation.id}, now ${operation.status}.]`
      )
      return { planId: plan.id, operationId: operation.id, status: operation.status }
    } catch (error) {
      plan.merge({ status: 'pending', decidedAt: null })
      await plan.save()
      if (error instanceof OperationError) return ctx.response.badRequest({ error: error.message })
      if (error instanceof vineErrors.E_VALIDATION_ERROR)
        return ctx.response.badRequest({ error: 'The proposed input is no longer valid' })
      throw error
    }
  }

  async reject(ctx: HttpContext) {
    const user = ctx.auth.getUserOrFail()
    const plan = await CopilotPlan.query()
      .where('id', ctx.params.id)
      .where('user_id', user.id)
      .first()
    if (!plan) return ctx.response.notFound({ error: 'Plan not found' })
    if (plan.status !== 'pending')
      return ctx.response.conflict({ error: `This plan was already ${plan.status}` })
    plan.merge({ status: 'rejected', decidedAt: DateTime.now() })
    await plan.save()
    await noteDecision(plan, `[I rejected the proposed ${plan.operation}.]`)
    return { planId: plan.id, status: 'rejected' }
  }

  async destroy(ctx: HttpContext) {
    const conversation = await conversationFor(ctx, ctx.params.id)
    if (!conversation) return ctx.response.notFound({ error: 'Conversation not found' })
    await conversation.delete()
    return { deleted: true }
  }

  /** GET /settings/ai (admins). */
  async settings(ctx: HttpContext) {
    const cfg = await copilotConfig()
    const def = operations.all().find((d) => d.name === 'copilot.settings.set')!
    const recentOps = await Operation.query()
      .where('name', 'copilot.settings.set')
      .orderBy('created_at', 'desc')
      .limit(1)
    return ctx.inertia.render('settings/ai', {
      config: publicConfig(cfg),
      operation: describe(def),
      lastChange: recentOps[0]
        ? { id: recentOps[0].id, at: recentOps[0].createdAt.toISO()!, by: recentOps[0].actorName }
        : null,
    })
  }
}
