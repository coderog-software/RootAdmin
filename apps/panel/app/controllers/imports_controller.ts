import { createHash } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import { mkdir, rm, stat } from 'node:fs/promises'
import { dirname } from 'node:path'
import { Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { DateTime } from 'luxon'
import { errors as vineErrors } from '@vinejs/vine'
import type { HttpContext } from '@adonisjs/core/http'
import CpanelImport from '#models/cpanel_import'
import Operation from '#models/operation'
import { summarize } from '#services/cpanel_backup'
import { maxUploadMb, removeExpired } from '#services/cpanel_uploads'
import Server from '#models/server'
import Customer from '#models/customer'
import { hasRole } from '#app/access'
import { operations } from '#app/operations/index'
import { OperationError } from '#app/operations/errors'
import { denyRequest } from '#app/operations/policy'
import engine from '#services/operation_engine'
import { actorFrom } from '#services/actor'

/**
 * Imports from Vercel and Netlify (M18). Finding projects runs
 * import.preview and answers as JSON, so the token stays in the page and is
 * never put in a URL or a session; importing runs import.run.
 */
export default class ImportsController {
  async index(ctx: HttpContext) {
    const actor = actorFrom(ctx)
    const run = operations.get('import.run')
    const cpanel = operations.get('cpanel.import')
    const fetchOp = operations.get('cpanel.fetch')
    const urlOp = operations.get('cpanel.fetch_url')
    const admin = hasRole(actor.role, 'admin')
    const servers = await Server.query().orderBy('name')
    const customers = admin ? await Customer.query().orderBy('name') : []
    return ctx.inertia.render('imports/index', {
      servers: servers
        .filter((s) => s.status === 'online' || s.status === 'offline')
        .map((s) => ({ id: s.id, name: s.name })),
      customers: customers
        .filter((c) => c.status === 'active')
        .map((c) => ({ id: c.id, name: c.name })),
      canImport: !!run && denyRequest(run, actor) === null,
      canImportCpanel: !!cpanel && denyRequest(cpanel, actor) === null,
      canFetchCpanel: !!fetchOp && denyRequest(fetchOp, actor) === null,
      canFetchUrl: !!urlOp && denyRequest(urlOp, actor) === null,
      maxUploadMb: maxUploadMb(),
      isAdmin: admin,
    })
  }

  /**
   * POST /imports/cpanel: the raw backup file as the body
   * (application/octet-stream), streamed to tmp/imports with a size cap and
   * a checksum, then read for its sites and databases.
   */
  async cpanelUpload(ctx: HttpContext) {
    const op = operations.get('cpanel.import')
    const denied = op ? denyRequest(op, actorFrom(ctx)) : 'Not available'
    if (denied) return ctx.response.forbidden({ error: denied })
    if (
      !/^application\/(octet-stream|gzip|x-gzip)$/.test(ctx.request.header('content-type') ?? '')
    ) {
      return ctx.response.badRequest({ error: 'Send the backup file itself' })
    }
    await removeExpired()
    const max = maxUploadMb() * 1024 * 1024
    const declared = Number(ctx.request.header('content-length') ?? 0)
    if (declared > max) {
      return ctx.response.badRequest({ error: `The backup is larger than ${maxUploadMb()} MB` })
    }
    const row = new CpanelImport()
    row.id = crypto.randomUUID()
    const file = CpanelImport.pathFor(row.id)
    await mkdir(dirname(file), { recursive: true, mode: 0o700 })
    const hash = createHash('sha256')
    let size = 0
    const meter = new Transform({
      transform(chunk: Buffer, _enc, done) {
        size += chunk.length
        if (size > max) return done(new Error(`The backup is larger than ${maxUploadMb()} MB`))
        hash.update(chunk)
        done(null, chunk)
      },
    })
    try {
      await pipeline(ctx.request.request, meter, createWriteStream(file, { mode: 0o600 }))
      if (!size) throw new Error('The file is empty')
      const summary = await summarize(file)
      row.merge({
        fileName: cleanName(ctx.request.header('x-file-name') ?? 'backup.tar.gz'),
        size,
        sha256: hash.digest('hex'),
        status: 'uploaded',
        summary: JSON.stringify(summary),
        createdById: ctx.auth.user?.id ?? null,
        expiresAt: DateTime.now().plus({ hours: 24 }),
      })
      await row.save()
      return { importId: row.id, fileName: row.fileName, size, summary }
    } catch (error) {
      await rm(file, { force: true })
      const message = (error as Error).message
      const known = /backup|file|gzip|header|larger|empty|ends early/i.test(message)
      return ctx.response.badRequest({
        error: known ? message : 'That file could not be read as a cPanel backup',
      })
    }
  }

  /**
   * GET /agent/v1/imports/:id/archive: the backup, for the one server whose
   * agent was given a cpanel.site job for it.
   */
  async archive({ params, server, response }: HttpContext) {
    const row = await CpanelImport.find(params.id)
    if (
      !row ||
      !server ||
      row.serverId !== server.id ||
      row.status !== 'importing' ||
      row.expiresAt < DateTime.now()
    ) {
      return response.notFound({ error: 'No such import for this server' })
    }
    const file = row.archivePath
    const info = await stat(file).catch(() => null)
    if (!info || info.size !== Number(row.size))
      return response.notFound({ error: 'The backup is gone' })
    response.header('Content-Type', 'application/gzip')
    response.header('Content-Length', String(info.size))
    return response.stream(createReadStream(file))
  }

  /**
   * POST /imports/cpanel/fetch: starts cpanel.fetch (cPanel makes a backup,
   * which takes minutes) and answers its id at once. The token stays in the
   * request body and the operation's encrypted input.
   */
  async cpanelFetch(ctx: HttpContext) {
    const body = ctx.request.only(['host', 'port', 'user', 'token'])
    const input: Record<string, unknown> = { host: body.host, user: body.user, token: body.token }
    if (body.port) input.port = Number(body.port)
    try {
      const { operation } = await engine.request('cpanel.fetch', input, actorFrom(ctx))
      return { operationId: operation.id }
    } catch (error) {
      if (error instanceof vineErrors.E_VALIDATION_ERROR) {
        return ctx.response.badRequest({ error: 'Enter the cPanel host, user name and API token' })
      }
      if (error instanceof OperationError) return ctx.response.badRequest({ error: error.message })
      throw error
    }
  }

  /** POST /imports/cpanel/url: starts cpanel.fetch_url and answers its id at once. */
  async cpanelUrl(ctx: HttpContext) {
    try {
      const { operation } = await engine.request(
        'cpanel.fetch_url',
        { url: ctx.request.input('url') },
        actorFrom(ctx)
      )
      return { operationId: operation.id }
    } catch (error) {
      if (error instanceof vineErrors.E_VALIDATION_ERROR) {
        return ctx.response.badRequest({ error: 'Paste the https link of the backup' })
      }
      if (error instanceof OperationError) return ctx.response.badRequest({ error: error.message })
      throw error
    }
  }

  /** GET /imports/cpanel/fetch/:id: how a fetch started by this person is going. */
  async cpanelFetchStatus(ctx: HttpContext) {
    const op = await Operation.find(ctx.params.id)
    const actor = actorFrom(ctx)
    if (!op || !FETCHES.includes(op.name) || op.actorId === null || op.actorId !== actor.id) {
      return ctx.response.notFound({ error: 'No such fetch' })
    }
    if (op.status === 'succeeded') {
      return { status: 'done', upload: JSON.parse(op.result ?? '{}') }
    }
    if (['queued', 'running'].includes(op.status)) return { status: 'running' }
    return { status: 'failed', error: op.error ?? `The fetch ${op.status}` }
  }

  async preview(ctx: HttpContext) {
    const body = ctx.request.only(['provider', 'token', 'teamId'])
    const input: Record<string, unknown> = { provider: body.provider, token: body.token }
    if (body.teamId) input.teamId = body.teamId
    try {
      const { operation } = await engine.request('import.preview', input, actorFrom(ctx))
      const done = await engine.settle(operation.id, 120_000)
      if (done.status === 'succeeded') return JSON.parse(done.result ?? '{}')
      if (done.status === 'failed') return ctx.response.badRequest({ error: done.error })
      return ctx.response.badRequest({ error: 'Still looking; see Operations for the result' })
    } catch (error) {
      if (error instanceof vineErrors.E_VALIDATION_ERROR) {
        return ctx.response.badRequest({ error: 'Choose a provider and paste a token' })
      }
      if (error instanceof OperationError) return ctx.response.badRequest({ error: error.message })
      throw error
    }
  }
}

const FETCHES = ['cpanel.fetch', 'cpanel.fetch_url']

function cleanName(name: string) {
  let decoded = name
  try {
    decoded = decodeURIComponent(name)
  } catch {}
  return decoded.replace(/[^A-Za-z0-9._ -]/g, '_').slice(0, 200) || 'backup.tar.gz'
}
