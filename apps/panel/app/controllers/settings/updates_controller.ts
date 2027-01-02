import type { HttpContext } from '@adonisjs/core/http'
import vine from '@vinejs/vine'
import Operation from '#models/operation'
import Server from '#models/server'
import engine from '#services/operation_engine'
import { actorFrom } from '#services/actor'
import {
  agentBehind,
  channel,
  factsOf,
  inProgress,
  lastCheck,
  newReleases,
  runningVersion,
  updateBlocked,
  updateSettings,
  updateStatus,
} from '#services/updates'

/** What the page's own buttons request; the operations check who may. */
const requestValidator = vine.create({
  name: vine.enum([
    'panel.update',
    'panel.update.check',
    'panel.update.set',
    'panel.channel.set',
    'server.agent.update',
  ] as const),
  input: vine.object({}).allowUnknownProperties(),
})

async function state() {
  const status = await updateStatus()
  const op = await Operation.query()
    .where('name', 'panel.update')
    .orderBy('created_at', 'desc')
    .first()
  return {
    version: runningVersion(),
    busy: inProgress(status) || Boolean(op && ['queued', 'running'].includes(op.status)),
    last: status && {
      state: status.state,
      from: status.from,
      to: status.to,
      message: status.message,
      startedAt: status.startedAt.toISO()!,
    },
    // Covers failures before the updater started, such as a busy panel.
    error: op?.status === 'failed' ? op.error : null,
  }
}

/** Settings › Updates (admins). Changes go through panel.* and server.agent.update operations. */
export default class UpdatesController {
  async show({ inertia }: HttpContext) {
    const check = await lastCheck()
    const mine = runningVersion()
    const servers = await Server.query()
      .whereNotNull('enrolled_at')
      .whereNull('disabled_at')
      .orderBy('name')
    return inertia.render('settings/updates', {
      state: await state(),
      channel: await channel(),
      settings: await updateSettings(),
      blocked: await updateBlocked(),
      checkedAt: check?.checkedAt ?? null,
      checkError: check?.error ?? null,
      releases: await newReleases(),
      current: check?.releases.find((r) => r.version === mine) ?? null,
      servers: servers.map((s) => ({
        id: s.id,
        name: s.name,
        status: s.status,
        agentVersion: s.agentVersion,
        behind: agentBehind(s.agentVersion),
        panelHost: factsOf(s).panelHost === true,
        agentUpdate: factsOf(s).agentUpdate === true,
      })),
    })
  }

  /**
   * Requests an operation and comes back to this page, which shows how it
   * goes. The short ones are waited for, so the page is right when it loads.
   */
  async store(ctx: HttpContext) {
    const { request, response, session } = ctx
    const { name, input } = await request.validateUsing(requestValidator)
    const { operation } = await engine.request(name, input, actorFrom(ctx))
    if (name === 'panel.update') return response.redirect().toRoute('settings.updates')
    if (name === 'server.agent.update') {
      session.flash('success', 'The agent is updating. It takes about a minute.')
      return response.redirect().toRoute('settings.updates')
    }
    const op = await engine.settle(operation.id, 20_000)
    if (op.status === 'failed') session.flash('error', op.error ?? 'That did not work')
    else session.flash('success', name === 'panel.update.check' ? 'Checked' : 'Saved')
    return response.redirect().toRoute('settings.updates')
  }

  /** Polled by the page while the panel restarts under it. */
  async status({ response }: HttpContext) {
    return response.json(await state())
  }
}
