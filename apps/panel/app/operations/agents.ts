import vine from '@vinejs/vine'
import { DateTime } from 'luxon'
import User from '#models/user'
import AgentPolicy from '#models/agent_policy'
import { defineOperation, operations } from '#app/operations/registry'
import { AUTO_RUN_LEVELS, type AutoRunLevel } from '#app/operations/policy'

/** AI agent policies (M14). */
defineOperation({
  name: 'agent.policy.set',
  version: 1,
  title: "Set an AI agent's policy",
  description:
    'Chooses which operations an AI agent may request, the highest risk it may run without a person approving (critical always needs approval), and how many operations it may request in 24 hours.',
  scope: 'team:admin',
  minRole: 'admin',
  risk: 'medium',
  input: vine.create({
    agentId: vine.number().withoutDecimals().positive(),
    operations: vine
      .array(
        vine
          .string()
          .trim()
          .regex(/^[a-z][a-z0-9_.]{1,79}$/)
      )
      .maxLength(200)
      .distinct()
      .nullable(),
    autoRunMaxRisk: vine.enum(AUTO_RUN_LEVELS),
    dailyLimit: vine.number().withoutDecimals().min(0).max(100000).nullable(),
  }),
  fields: [
    { name: 'agentId', label: 'Agent', type: 'text' },
    {
      name: 'autoRunMaxRisk',
      label: 'Runs without approval up to',
      type: 'select',
      options: AUTO_RUN_LEVELS,
    },
    { name: 'dailyLimit', label: 'Operations per 24 hours', type: 'text', optional: true },
  ],
  idempotent: true,
  maxAttempts: 1,
  async run(input: {
    agentId: number
    operations: string[] | null
    autoRunMaxRisk: AutoRunLevel
    dailyLimit: number | null
  }) {
    const agent = await User.query().where('id', input.agentId).where('kind', 'agent').first()
    if (!agent) throw new Error('No such AI agent')
    const known = new Set(operations.all().map((d) => d.name))
    const unknown = (input.operations ?? []).filter((n) => !known.has(n))
    if (unknown.length) throw new Error(`Unknown operations: ${unknown.join(', ')}`)
    const row = (await AgentPolicy.find(agent.id)) ?? new AgentPolicy()
    row.merge({
      userId: agent.id,
      operations: input.operations ? JSON.stringify([...input.operations].sort()) : null,
      autoRunMaxRisk: input.autoRunMaxRisk,
      dailyLimit: input.dailyLimit,
      updatedAt: DateTime.now(),
    })
    await row.save()
    return {
      agentId: agent.id,
      operations: input.operations?.length ?? 'any',
      autoRunMaxRisk: input.autoRunMaxRisk,
      dailyLimit: input.dailyLimit,
    }
  },
})
