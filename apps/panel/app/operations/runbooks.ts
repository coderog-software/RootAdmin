import { randomUUID } from 'node:crypto'
import vine, { errors as vineErrors } from '@vinejs/vine'
import { DateTime } from 'luxon'
import User from '#models/user'
import AlertRule from '#models/alert_rule'
import Runbook from '#models/runbook'
import { defineOperation, operations } from '#app/operations/registry'
import { denyRequest } from '#app/operations/policy'
import { actorFromUser } from '#services/actor'
import { validCron } from '#services/cron'
import {
  MAX_STEPS,
  PLACEHOLDERS,
  TRIGGERS,
  type Trigger,
  fill,
  unknownPlaceholders,
} from '#services/runbook_steps'

/** Runbooks (M14 part 2). */

type StepInput = { operation: string; input: Record<string, unknown> }

/** Sample values for placeholders, so steps can be validated when saved. */
const SAMPLE = Object.fromEntries(
  PLACEHOLDERS.map((p) => [p, p.endsWith('Id') ? randomUUID() : 'sample'])
)

async function checkSteps(steps: StepInput[], runAs: User) {
  const actor = actorFromUser(runAs, 'system')
  for (const [i, step] of steps.entries()) {
    const n = i + 1
    const def = operations.get(step.operation)
    if (!def) throw new Error(`Step ${n}: unknown operation ${step.operation}`)
    if (def.name.startsWith('runbook.')) throw new Error(`Step ${n}: runbooks cannot run runbooks`)
    const denied = denyRequest(def, actor)
    if (denied)
      throw new Error(
        `Step ${n} (${def.name}): ${runAs.fullName ?? 'that account'} cannot run it. ${denied}`
      )
    if (def.fields.some((f) => f.sensitive && step.input[f.name] !== undefined)) {
      throw new Error(`Step ${n} (${def.name}): runbooks cannot hold secrets`)
    }
    const unknown = unknownPlaceholders(step.input)
    if (unknown.length) {
      throw new Error(
        `Step ${n}: unknown placeholder ${unknown.map((u) => `{{${u}}}`).join(', ')}. Use ${PLACEHOLDERS.map((p) => `{{${p}}}`).join(', ')}`
      )
    }
    try {
      await def.input.validate(fill(step.input, SAMPLE))
    } catch (error) {
      if (error instanceof vineErrors.E_VALIDATION_ERROR) {
        const msgs = (error.messages as { message: string }[]).map((m) => m.message)
        throw new Error(`Step ${n} (${def.name}): ${msgs.join('; ')}`)
      }
      throw error
    }
  }
}

defineOperation({
  name: 'runbook.set',
  version: 1,
  title: 'Save a runbook',
  description:
    'Creates or updates a runbook: up to 20 operations that run one after another, by hand, on a schedule, or when an alert rule fires. Steps run as you or as an AI agent (whose policy then applies). Step inputs may use {{serverId}}, {{projectId}}, {{addonId}}, {{checkId}}, {{event}}, {{subject}} and {{message}} from the alert that started the run.',
  scope: 'team:admin',
  minRole: 'admin',
  risk: 'high',
  input: vine.create({
    runbookId: vine.string().uuid().optional(),
    name: vine.string().trim().minLength(1).maxLength(80),
    description: vine.string().trim().maxLength(280).optional(),
    runAsId: vine.number().withoutDecimals().positive(),
    steps: vine
      .array(
        vine.object({
          operation: vine
            .string()
            .trim()
            .regex(/^[a-z][a-z0-9_.]{1,79}$/),
          input: vine.record(vine.any().nullable()),
        })
      )
      .minLength(1)
      .maxLength(MAX_STEPS),
    trigger: vine.enum(TRIGGERS),
    schedule: vine.string().trim().maxLength(100).optional(),
    alertRuleId: vine.string().uuid().optional(),
    cooldownMinutes: vine.number().withoutDecimals().min(1).max(10080).optional(),
    enabled: vine.boolean(),
  }),
  fields: [
    { name: 'name', label: 'Name', type: 'text' },
    { name: 'trigger', label: 'Trigger', type: 'select', options: TRIGGERS },
    { name: 'schedule', label: 'Schedule (cron, UTC)', type: 'text', optional: true },
    { name: 'enabled', label: 'Enabled', type: 'boolean' },
  ],
  idempotent: true,
  maxAttempts: 1,
  async run(
    input: {
      runbookId?: string
      name: string
      description?: string
      runAsId: number
      steps: StepInput[]
      trigger: Trigger
      schedule?: string
      alertRuleId?: string
      cooldownMinutes?: number
      enabled: boolean
    },
    { actor }
  ) {
    const runAs = await User.find(input.runAsId)
    if (!runAs || runAs.disabledAt) throw new Error('Choose an active account to run as')
    // Only yourself or an AI agent: never another person.
    if (runAs.kind !== 'agent' && runAs.id !== actor.id) {
      throw new Error('A runbook runs as you or as an AI agent, not as another person')
    }
    await checkSteps(input.steps, runAs)
    if (input.trigger === 'schedule' && !(input.schedule && validCron(input.schedule))) {
      throw new Error('Enter a cron schedule, such as "*/15 * * * *" or "@daily"')
    }
    if (input.trigger === 'alert') {
      if (!input.alertRuleId || !(await AlertRule.find(input.alertRuleId))) {
        throw new Error('Choose the alert rule that starts this runbook')
      }
    }
    const row = input.runbookId
      ? await Runbook.find(input.runbookId)
      : Object.assign(new Runbook(), { createdById: actor.id })
    if (!row) throw new Error('Runbook not found')
    row.merge({
      name: input.name,
      description: input.description ?? null,
      runAsId: runAs.id,
      steps: JSON.stringify(input.steps),
      trigger: input.trigger,
      schedule: input.trigger === 'schedule' ? input.schedule! : null,
      alertRuleId: input.trigger === 'alert' ? input.alertRuleId! : null,
      cooldownMinutes: input.cooldownMinutes ?? 15,
      enabled: input.enabled,
      updatedAt: DateTime.now(),
    })
    await row.save()
    return { runbookId: row.id, steps: input.steps.length, trigger: input.trigger }
  },
})

defineOperation({
  name: 'runbook.remove',
  version: 1,
  title: 'Delete a runbook',
  description: 'Deletes a runbook and its run history. Operations it started are kept.',
  scope: 'team:admin',
  minRole: 'admin',
  risk: 'medium',
  input: vine.create({ runbookId: vine.string().uuid() }),
  fields: [{ name: 'runbookId', label: 'Runbook id', type: 'text' }],
  idempotent: true,
  maxAttempts: 1,
  async run(input: { runbookId: string }) {
    const row = await Runbook.find(input.runbookId)
    if (!row) throw new Error('Runbook not found')
    await row.delete()
    return { deleted: true }
  },
})

defineOperation({
  name: 'runbook.run',
  version: 1,
  title: 'Run a runbook now',
  description:
    'Starts a runbook by hand. Its steps run one after another as the runbook says; each is its own operation.',
  scope: 'team:admin',
  minRole: 'admin',
  risk: 'medium',
  input: vine.create({ runbookId: vine.string().uuid() }),
  fields: [{ name: 'runbookId', label: 'Runbook id', type: 'text' }],
  idempotent: false,
  maxAttempts: 1,
  async run(input: { runbookId: string }, { actor }) {
    const row = await Runbook.find(input.runbookId)
    if (!row) throw new Error('Runbook not found')
    if (!row.enabled) throw new Error('This runbook is turned off')
    // Loaded here: the runner starts operations, and operations load this file.
    const { startRun } = await import('#services/runbooks')
    const run = await startRun(row, 'manual', { by: actor.name ?? 'someone' })
    return { runId: run.id, status: run.status, error: run.error }
  },
})
