import vine from '@vinejs/vine'
import { DateTime } from 'luxon'
import Build from '#models/build'
import CronJob from '#models/cron_job'
import Deployment from '#models/deployment'
import Process from '#models/process'
import Project from '#models/project'
import { defineOperation } from '#app/operations/registry'
import { splitCommand, validCron } from '#services/cron'
import { NETWORK, assertNotApp, envFor, limitsFor } from '#services/deploys'
import { runOnServer } from '#services/server_jobs'
import { emit } from '#services/alerts'
import { assertActive, assertRoom, oneMore, tenantArg } from '#services/customer_limits'

/** Worker processes and cron jobs (M9). */

const PROCESS_NAME = /^[a-z][a-z0-9-]{0,19}$/
const CRON_NAME = /^[a-z][a-z0-9-]{0,39}$/
const MAX_CRON_TIMEOUT = 3600

const commandRule = vine.createRule((value, _options, field) => {
  let argv: string[] = []
  try {
    argv = typeof value === 'string' ? splitCommand(value) : []
  } catch (error) {
    field.report((error as Error).message, 'command', field)
    return
  }
  if (!argv.length || argv.length > 64 || argv.some((a) => a.length > 4096)) {
    field.report(
      'The {{ field }} must be a command line, e.g. php artisan queue:work',
      'command',
      field
    )
  }
})

const cronRule = vine.createRule((value, _options, field) => {
  if (typeof value !== 'string' || !validCron(value)) {
    field.report(
      'The {{ field }} must be a five-field cron schedule, e.g. */5 * * * *',
      'cron',
      field
    )
  }
})

const commandField = () => vine.string().trim().maxLength(2000).use(commandRule())

defineOperation({
  name: 'project.process.set',
  version: 1,
  title: 'Add or change a worker',
  description:
    'A long-running process started from the same build as the web app (a queue worker, for example). Production only; takes effect on the next deploy.',
  scope: 'projects:write',
  minRole: 'member',
  risk: 'medium',
  takesCommand: true,
  input: vine.create({
    projectId: vine.string().uuid(),
    name: vine.string().trim().toLowerCase().regex(PROCESS_NAME),
    command: commandField(),
  }),
  fields: [
    { name: 'projectId', label: 'Project id', type: 'text' },
    { name: 'name', label: 'Name', type: 'text', help: 'e.g. queue' },
    { name: 'command', label: 'Command', type: 'text', help: 'e.g. php artisan queue:work' },
  ],
  idempotent: true,
  async run(input: { projectId: string; name: string; command: string }) {
    const project = await Project.find(input.projectId)
    if (!project) throw new Error('Project not found')
    assertNotApp(
      project,
      project.app
        ? 'runs its image as it is, without extra processes'
        : 'defines its workers as services in its compose file'
    )
    const existing = await Process.query()
      .where('project_id', project.id)
      .where('name', input.name)
      .first()
    // A new worker is one more container for a hosting customer's package (M17).
    if (!existing) await assertRoom(project.customerId, await oneMore(project))
    const proc = existing ?? new Process()
    proc.merge({
      projectId: project.id,
      name: input.name,
      command: JSON.stringify(splitCommand(input.command)),
    })
    await proc.save()
    return { name: proc.name, command: proc.argv, updated: !!existing }
  },
})

defineOperation({
  name: 'project.process.remove',
  version: 1,
  title: 'Remove a worker',
  description: 'The worker stops at the next deploy.',
  scope: 'projects:write',
  minRole: 'member',
  risk: 'medium',
  input: vine.create({
    projectId: vine.string().uuid(),
    name: vine.string().trim().regex(PROCESS_NAME),
  }),
  fields: [
    { name: 'projectId', label: 'Project id', type: 'text' },
    { name: 'name', label: 'Name', type: 'text' },
  ],
  idempotent: true,
  async run(input: { projectId: string; name: string }) {
    const removed = await Process.query()
      .where('project_id', input.projectId)
      .where('name', input.name)
      .delete()
    return { name: input.name, removed: Number(removed[0] ?? removed) > 0 }
  },
})

defineOperation({
  name: 'project.cron.set',
  version: 1,
  title: 'Add or change a cron job',
  description:
    'Runs a command on a schedule (UTC) from the live production build: in a fresh container, or as a sandboxed process for native projects.',
  scope: 'projects:write',
  minRole: 'member',
  risk: 'medium',
  takesCommand: true,
  input: vine.create({
    projectId: vine.string().uuid(),
    name: vine.string().trim().toLowerCase().regex(CRON_NAME),
    schedule: vine.string().trim().maxLength(100).use(cronRule()),
    command: commandField(),
    timeoutSeconds: vine.number().withoutDecimals().min(1).max(MAX_CRON_TIMEOUT).optional(),
    enabled: vine.boolean().optional(),
  }),
  fields: [
    { name: 'projectId', label: 'Project id', type: 'text' },
    { name: 'name', label: 'Name', type: 'text', help: 'e.g. nightly-report' },
    { name: 'schedule', label: 'Schedule (UTC)', type: 'text', help: 'e.g. */5 * * * * or @daily' },
    { name: 'command', label: 'Command', type: 'text', help: 'e.g. php artisan schedule:run' },
    { name: 'timeoutSeconds', label: 'Timeout (seconds)', type: 'text', optional: true },
    { name: 'enabled', label: 'Enabled', type: 'boolean', optional: true },
  ],
  idempotent: true,
  async run(input: {
    projectId: string
    name: string
    schedule: string
    command: string
    timeoutSeconds?: number
    enabled?: boolean
  }) {
    const project = await Project.find(input.projectId)
    if (!project) throw new Error('Project not found')
    assertNotApp(
      project,
      project.app
        ? 'runs its image as it is, without cron jobs'
        : 'has no cron jobs; add a scheduler service to its compose file'
    )
    const existing = await CronJob.query()
      .where('project_id', project.id)
      .where('name', input.name)
      .first()
    const job = existing ?? new CronJob()
    job.merge({
      projectId: project.id,
      name: input.name,
      schedule: input.schedule,
      command: JSON.stringify(splitCommand(input.command)),
      timeoutSeconds: input.timeoutSeconds ?? job.timeoutSeconds ?? 600,
      enabled: input.enabled ?? job.enabled ?? true,
    })
    await job.save()
    return { id: job.id, name: job.name, schedule: job.schedule, updated: !!existing }
  },
})

defineOperation({
  name: 'project.cron.remove',
  version: 1,
  title: 'Remove a cron job',
  description: 'Deletes the schedule. A run in progress finishes.',
  scope: 'projects:write',
  minRole: 'member',
  risk: 'medium',
  input: vine.create({
    projectId: vine.string().uuid(),
    name: vine.string().trim().regex(CRON_NAME),
  }),
  fields: [
    { name: 'projectId', label: 'Project id', type: 'text' },
    { name: 'name', label: 'Name', type: 'text' },
  ],
  idempotent: true,
  async run(input: { projectId: string; name: string }) {
    const removed = await CronJob.query()
      .where('project_id', input.projectId)
      .where('name', input.name)
      .delete()
    return { name: input.name, removed: Number(removed[0] ?? removed) > 0 }
  },
})

defineOperation({
  name: 'project.cron.run',
  version: 1,
  title: 'Run a cron job',
  description:
    'Runs a cron job now from the live production build (a fresh container, or a sandboxed process for native projects) and records the result.',
  scope: 'projects:write',
  minRole: 'member',
  risk: 'medium',
  input: vine.create({ cronJobId: vine.number().withoutDecimals().min(1) }),
  fields: [{ name: 'cronJobId', label: 'Cron job id', type: 'text' }],
  idempotent: false,
  maxAttempts: 1,
  timeoutMs: (MAX_CRON_TIMEOUT + 120) * 1000,
  async run(input: { cronJobId: number }, ctx) {
    const job = await CronJob.find(input.cronJobId)
    if (!job) throw new Error('Cron job not found')
    const project = await Project.findOrFail(job.projectId)
    await assertActive(project)
    const finish = async (status: 'succeeded' | 'failed') => {
      job.merge({ lastStatus: status, lastOperationId: ctx.operationId })
      if (ctx.actor.kind !== 'system') job.lastRunAt = DateTime.now()
      await job.save()
    }
    try {
      const live = await Deployment.query()
        .where('project_id', project.id)
        .where('environment', 'production')
        .where('status', 'active')
        .orderBy('number', 'desc')
        .first()
      if (!live)
        throw new Error('Nothing is deployed to production yet, so there is no image to run')
      const build = await Build.findOrFail(live.buildId)
      const out = await runOnServer(
        project.serverId,
        'container.once',
        {
          name: `ra-${project.slug}-cron-${job.id}`,
          image: build.image,
          command: job.argv,
          env: await envFor(project, 'production', 0),
          limits: limitsFor(project),
          network: NETWORK,
          timeoutSeconds: job.timeoutSeconds,
          ...(await tenantArg(project.customerId)),
        },
        ctx.operationId,
        (job.timeoutSeconds + 60) * 1000
      )
      await finish('succeeded')
      return { cron: job.name, ...(out as Record<string, unknown>) }
    } catch (error) {
      await finish('failed')
      await emit(
        'cron.failed',
        `cron:${job.id}`,
        project.serverId,
        `Cron job ${job.name} of ${project.name} failed: ${(error as Error).message.slice(0, 300)}`
      )
      throw error
    }
  },
})
