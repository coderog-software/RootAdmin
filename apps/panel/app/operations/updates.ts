import { setTimeout as sleep } from 'node:timers/promises'
import { DateTime } from 'luxon'
import vine from '@vinejs/vine'
import Operation from '#models/operation'
import Server from '#models/server'
import { defineOperation, type RunContext } from '#app/operations/registry'
import { runOnServer } from '#services/server_jobs'
import {
  type Channel,
  type UpdateStatus,
  VERSION_RE,
  agentBehind,
  agentBusy,
  availableUpdate,
  checkReleases,
  factsOf,
  inProgress,
  newer,
  panelServer,
  runningVersion,
  saveUpdateSettings,
  updateBlocked,
  updateSettings,
  updateStatus,
} from '#services/updates'

/** Updates of the panel and its agents (ADR 0049). */

const versionField = () => vine.string().trim().regex(VERSION_RE)

/** Wait for `check` to give an answer; stops when the panel shuts down. */
async function until<T>(check: () => Promise<T | null>, ms: number, ctx: RunContext, late: string) {
  const deadline = Date.now() + ms
  for (;;) {
    const found = await check()
    if (found !== null) return found
    if (Date.now() >= deadline) throw new Error(late)
    // Picked up again by the next panel process: these operations are idempotent.
    await sleep(1000, undefined, { signal: ctx.signal }).catch(() => {
      throw new Error('The panel is restarting')
    })
  }
}

defineOperation({
  name: 'panel.update.check',
  version: 1,
  title: 'Check for RootAdmin updates',
  description:
    'Asks GitHub which RootAdmin releases exist. Sends nothing about this panel or its servers.',
  scope: 'servers:read',
  minRole: 'admin',
  risk: 'low',
  input: vine.create({}),
  fields: [],
  idempotent: true,
  maxAttempts: 1,
  async run() {
    const check = await checkReleases()
    if (check.error) throw new Error(check.error)
    const found = await availableUpdate()
    return { version: runningVersion() ?? 'development', available: found?.version ?? null }
  },
})

defineOperation({
  name: 'panel.update',
  version: 1,
  title: 'Update RootAdmin',
  description:
    "Moves the panel and the agent on its server to a newer release: the newest of this server's channel, or the version given. The panel is away for about a minute; sites and apps keep running. The database is copied first, and everything goes back if the new version does not start.",
  scope: 'servers:write',
  minRole: 'admin',
  risk: 'high',
  input: vine.create({ version: versionField().optional() }),
  fields: [
    {
      name: 'version',
      label: 'Version',
      type: 'text',
      help: "Empty for the newest of this server's channel, or for example 0.2.0",
      optional: true,
    },
  ],
  // Interrupted by the restart it causes, then finished by the panel that comes up.
  idempotent: true,
  maxAttempts: 3,
  timeoutMs: 20 * 60_000,
  async run(input: { version?: string }, ctx) {
    const op = await Operation.findOrFail(ctx.operationId)
    const since = op.createdAt.startOf('second')
    const mine = async (): Promise<UpdateStatus | null> => {
      const s = await updateStatus()
      return s && s.startedAt >= since && (!input.version || s.to === input.version) ? s : null
    }
    if (!(await mine())) {
      const blocked = await updateBlocked()
      if (blocked) throw new Error(blocked)
      if (inProgress(await updateStatus())) throw new Error('Another update is running')
      const current = runningVersion()!
      let target = input.version
      if (!target) {
        const check = await checkReleases()
        if (check.error) throw new Error(check.error)
        const found = await availableUpdate()
        target = found?.version
        if (!target) return { version: current, updated: false }
      }
      if (target === current) return { version: current, updated: false }
      if (!newer(target, current)) {
        throw new Error(
          `This panel runs ${current}. To go back, run on the server: sudo rootadmin-update --version ${target}`
        )
      }
      const others = await Operation.query()
        .where('status', 'running')
        .whereNot('id', op.id)
        .whereNot('name', 'panel.update')
      if (others.length) {
        throw new Error(
          `${others.length} other operation(s) are running (${others[0].name}). Try again when they are done.`
        )
      }
      const server = await panelServer()
      if (!server) throw new Error("The agent on the panel's server is not connected")
      await runOnServer(server.id, 'panel.update', { version: target }, op.id)
    }
    // The updater reports through its status file, before and after the restart.
    const done = await until(
      async () => {
        const s = await mine()
        return s && s.state !== 'running' ? s : null
      },
      15 * 60_000,
      ctx,
      'The updater did not report back; see on the server: journalctl -u rootadmin-update'
    )
    if (done.state === 'failed') throw new Error(`Update to ${done.to} failed: ${done.message}`)
    return { version: done.to, from: done.from, updated: true }
  },
})

defineOperation({
  name: 'panel.channel.set',
  version: 1,
  title: 'Choose the release channel',
  description:
    'Stable gets finished releases only; beta also gets test releases. Changing it installs nothing by itself, and never moves the panel to an older version.',
  scope: 'servers:write',
  minRole: 'admin',
  risk: 'medium',
  input: vine.create({ channel: vine.enum(['stable', 'beta'] as const) }),
  fields: [{ name: 'channel', label: 'Channel', type: 'select', options: ['stable', 'beta'] }],
  idempotent: true,
  maxAttempts: 1,
  async run(input: { channel: Channel }, ctx) {
    const server = await panelServer()
    if (!server) {
      throw new Error(
        `The agent on the panel's server is not connected. Run there: sudo rootadmin-update --set-channel ${input.channel}`
      )
    }
    await runOnServer(server.id, 'panel.channel', { channel: input.channel }, ctx.operationId)
    return { channel: input.channel }
  },
})

defineOperation({
  name: 'panel.update.set',
  version: 1,
  title: 'Change automatic update settings',
  description:
    "Whether the panel looks for new releases twice a day, and whether server agents move to the panel's version on their own. The panel itself is never updated without someone asking.",
  scope: 'servers:write',
  minRole: 'admin',
  risk: 'medium',
  input: vine.create({ autoCheck: vine.boolean(), updateAgents: vine.boolean() }),
  fields: [
    { name: 'autoCheck', label: 'Look for new releases', type: 'boolean' },
    { name: 'updateAgents', label: 'Update server agents automatically', type: 'boolean' },
  ],
  idempotent: true,
  maxAttempts: 1,
  async run(input: { autoCheck: boolean; updateAgents: boolean }) {
    await saveUpdateSettings({ autoCheck: input.autoCheck, updateAgents: input.updateAgents })
    return updateSettings()
  },
})

defineOperation({
  name: 'server.agent.update',
  version: 1,
  title: "Update a server's agent",
  description:
    "Moves the agent on a server to this panel's version. The agent downloads the official release, checks it, restarts, and goes back to its old version if the new one cannot reach the panel. Sites and apps keep running.",
  scope: 'servers:write',
  minRole: 'admin',
  risk: 'medium',
  input: vine.create({ serverId: vine.string().uuid() }),
  fields: [{ name: 'serverId', label: 'Server', type: 'server' }],
  idempotent: true,
  maxAttempts: 2,
  timeoutMs: 20 * 60_000,
  async run(input: { serverId: string }, ctx) {
    const target = runningVersion()
    if (!target)
      throw new Error('This panel is a development build, so agents have no version to follow')
    const server = await Server.findOrFail(input.serverId)
    const from = server.agentVersion
    if (!agentBehind(from)) return { version: from, updated: false }
    const facts = factsOf(server)
    if (facts.panelHost) {
      throw new Error('This agent is updated together with the panel (Settings, Updates)')
    }
    if (!facts.agentUpdate) {
      throw new Error(
        'This agent cannot update itself: it is too old, updates are off in its config, or it does not run as a systemd service with Restart=always. Replace /usr/local/bin/rootadmin-agent once by hand.'
      )
    }
    if (await agentBusy(server.id)) {
      throw new Error(`The agent on ${server.name} is busy. Try again when its jobs are done.`)
    }
    const asked = DateTime.now()
    await runOnServer(server.id, 'agent.update', { version: target }, ctx.operationId, 10 * 60_000)
    await until(
      async () => {
        await server.refresh()
        return server.lastSeenAt && server.lastSeenAt > asked && !agentBehind(server.agentVersion)
          ? true
          : null
      },
      7 * 60_000,
      ctx,
      `The agent on ${server.name} did not come back as ${target}; it returns to ${from} by itself if the new version cannot reach the panel`
    )
    return { version: server.agentVersion, from, updated: true }
  },
})
