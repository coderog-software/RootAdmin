import { readFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { DateTime } from 'luxon'
import app from '@adonisjs/core/services/app'
import db from '@adonisjs/lucid/services/db'
import logger from '@adonisjs/core/services/logger'
import env from '#start/env'
import Operation from '#models/operation'
import Server from '#models/server'
import { settings } from '#services/settings'
import { safeRequest } from '#services/safe_http'
import { emit } from '#services/alerts'

/**
 * Updates of the panel and its agents (ADR 0049). The panel only looks up
 * which releases exist and asks an agent to install one by its version.
 * rootadmin-update (root, on the panel's server) does the panel's update and
 * owns the channel; both leave plain files under /etc/rootadmin that the
 * panel can read but not write.
 */

export type Channel = 'stable' | 'beta'
export interface Release {
  version: string
  publishedAt: string | null
  notes: string
  url: string
}
interface Check {
  checkedAt: string
  error: string | null
  releases: Release[]
}
export interface UpdateSettings {
  /** Look for new releases twice a day. */
  autoCheck: boolean
  /** Move agents to the panel's version on their own. */
  updateAgents: boolean
}
export interface UpdateStatus {
  state: 'running' | 'succeeded' | 'failed'
  from: string
  to: string
  startedAt: DateTime
  message: string
}

const RELEASES_URL = 'https://api.github.com/repos/coderog-software/RootAdmin/releases'
export const VERSION_RE = /^(\d{1,6})\.(\d{1,6})\.(\d{1,6})(?:-beta\.(\d{1,6}))?$/
const CHECK_KEY = 'updates.check'
const SETTINGS_KEY = 'updates.settings'
const CHECK_EVERY_HOURS = 12
const RETRY_AFTER_HOURS = 1
const MAX_NOTES = 20_000
/** Agents started per minute, so a fleet does not restart all at once. */
const AGENTS_PER_TICK = 3
const AGENT_RETRY_HOURS = 6

/** Files written on the panel's own server; replaceable in tests. */
export const paths = {
  release: '/etc/rootadmin/release',
  status: '/etc/rootadmin/update-status',
}

/* ---------------------------------------------------------------- versions */

const strip = (v: string) => v.replace(/^v/, '')

function parts(v: string) {
  const m = VERSION_RE.exec(strip(v))
  // No beta number sorts after every beta of the same version.
  return m ? [m[1], m[2], m[3], m[4] ?? Number.POSITIVE_INFINITY].map(Number) : null
}

/** Is `a` a later release than `b`? False when either is not a release version. */
export function newer(a: string, b: string) {
  const x = parts(a)
  const y = parts(b)
  if (!x || !y) return false
  const i = x.findIndex((n, j) => n !== y[j])
  return i >= 0 && x[i] > y[i]
}

let version: string | null | undefined

/** This panel's version, written into the release by its build. Null in development. */
export function runningVersion() {
  if (version === undefined) {
    try {
      const v = readFileSync(app.makePath('version'), 'utf8').trim()
      version = VERSION_RE.test(v) ? v : null
    } catch {
      version = null
    }
  }
  return version
}

/** For tests. */
export function setRunningVersion(v: string | null | undefined) {
  version = v
}

export function agentBehind(agentVersion: string | null) {
  const mine = runningVersion()
  return Boolean(mine && agentVersion && newer(mine, agentVersion))
}

/* -------------------------------------------------------- installed release */

/** Reads a KEY=value file. Null when it does not exist. */
async function readKeys(path: string) {
  try {
    const text = await readFile(path, 'utf8')
    return Object.fromEntries(
      text.split('\n').flatMap((line) => {
        const i = line.indexOf('=')
        return i > 0 ? [[line.slice(0, i), line.slice(i + 1).trim()]] : []
      })
    ) as Record<string, string>
  } catch {
    return null
  }
}

/** The channel this server follows; without the installer, the one its version is from. */
export async function channel(): Promise<Channel> {
  const installed = await readKeys(paths.release)
  const set = installed?.CHANNEL
  if (set === 'stable' || set === 'beta') return set
  return runningVersion()?.includes('-beta.') ? 'beta' : 'stable'
}

/** How the last rootadmin-update went, or null. */
export async function updateStatus(): Promise<UpdateStatus | null> {
  const s = await readKeys(paths.status)
  if (!s || !['running', 'succeeded', 'failed'].includes(s.STATE)) return null
  const startedAt = DateTime.fromISO(s.STARTED ?? '')
  if (!startedAt.isValid) return null
  return {
    state: s.STATE as UpdateStatus['state'],
    from: s.FROM ?? '',
    to: s.TO ?? '',
    startedAt,
    message: s.MESSAGE ?? '',
  }
}

/** An update that has not finished. After half an hour it was interrupted, not slow. */
export function inProgress(s: UpdateStatus | null, now = DateTime.now()) {
  return s?.state === 'running' && now.diff(s.startedAt, 'minutes').minutes < 30
}

/** The server the panel is installed on, when its agent can start an update. */
export async function panelServer() {
  const servers = await Server.query().whereNotNull('enrolled_at').whereNull('disabled_at')
  return servers.find((s) => s.status === 'online' && factsOf(s).panelHost) ?? null
}

/** Why the panel cannot be updated from here, or null when it can. */
export async function updateBlocked(): Promise<string | null> {
  if (!runningVersion()) return 'This is a development build, not a release.'
  if (env.get('DB_CONNECTION') === 'pg') {
    return 'This panel uses Postgres, which the updater does not back up. Back up the database, then run the command on each panel server.'
  }
  if (!(await panelServer())) {
    return "The agent on the panel's own server is not connected, or is too old to start updates."
  }
  return null
}

/* ---------------------------------------------------------------- releases */

export const updateSettings = async (): Promise<UpdateSettings> => ({
  autoCheck: true,
  updateAgents: true,
  ...(await settings.get<Partial<UpdateSettings>>(SETTINGS_KEY, {})),
})
export const saveUpdateSettings = (s: UpdateSettings) => settings.set(SETTINGS_KEY, s)

export const lastCheck = () => settings.get<Check | null>(CHECK_KEY, null)

/** Reads GitHub's releases answer; drafts and anything that is not a version are dropped. */
export function parseReleases(raw: unknown): Release[] {
  if (!Array.isArray(raw)) throw new Error('The release list has an unexpected format')
  return raw
    .flatMap((r: Record<string, unknown> | null): Release[] => {
      if (!r || r.draft || typeof r.tag_name !== 'string') return []
      const v = strip(r.tag_name)
      if (!VERSION_RE.test(v)) return []
      const url = typeof r.html_url === 'string' ? r.html_url : ''
      return [
        {
          version: v,
          publishedAt: typeof r.published_at === 'string' ? r.published_at : null,
          notes: typeof r.body === 'string' ? r.body.slice(0, MAX_NOTES) : '',
          url: url.startsWith('https://') ? url : '',
        },
      ]
    })
    .sort((a, b) => (newer(a.version, b.version) ? -1 : 1))
}

/** Releases newer than this panel on its channel, newest first. */
export async function newReleases(): Promise<Release[]> {
  const mine = runningVersion()
  const check = mine ? await lastCheck() : null
  if (!mine || !check) return []
  const beta = (await channel()) === 'beta'
  return check.releases.filter(
    (r) => newer(r.version, mine) && (beta || !r.version.includes('-beta.'))
  )
}

export async function availableUpdate(): Promise<Release | null> {
  const [newest] = await newReleases()
  return newest ?? null
}

/** Ask for the list of releases now. Sends nothing about this panel. */
export async function checkReleases(now = DateTime.now()) {
  const before = await lastCheck()
  const seen = await availableUpdate()
  const check: Check = {
    checkedAt: now.toUTC().toISO()!,
    error: null,
    releases: before?.releases ?? [],
  }
  try {
    const base = env.get('UPDATE_API_URL') ?? RELEASES_URL
    const res = await safeRequest(`${base}?per_page=50`, {
      headers: { 'Accept': 'application/vnd.github+json', 'User-Agent': 'RootAdmin-Updates/1' },
      timeoutMs: 15_000,
      maxBytes: 8 * 1024 * 1024,
    })
    if (res.status !== 200) throw new Error(`The release list answered ${res.status}`)
    if (res.truncated) throw new Error('The release list is too large')
    const mine = runningVersion()
    // Only what someone could move to, plus the notes of the running version.
    check.releases = parseReleases(JSON.parse(res.body)).filter(
      (r) => !mine || r.version === mine || newer(r.version, mine)
    )
  } catch (error) {
    check.error = (error as Error).message.slice(0, 300)
  }
  await settings.set(CHECK_KEY, check)
  const found = await availableUpdate()
  if (found && (!seen || newer(found.version, seen.version))) {
    await emit(
      'panel.update',
      'panel',
      null,
      `RootAdmin ${found.version} is available (this panel runs ${runningVersion()})`
    )
  }
  return check
}

/** From the scheduler: twice a day, or an hour after a failure. */
export async function checkWhenDue(now = DateTime.now()) {
  const { autoCheck } = await updateSettings()
  if (!runningVersion() || !autoCheck) return false
  const last = await lastCheck()
  const wait = last?.error ? RETRY_AFTER_HOURS : CHECK_EVERY_HOURS
  if (last && now.diff(DateTime.fromISO(last.checkedAt), 'hours').hours < wait) return false
  await checkReleases(now)
  return true
}

/* ------------------------------------------------------------------ agents */

export function factsOf(server: Server) {
  return (server.facts ? JSON.parse(server.facts) : {}) as {
    agentUpdate?: boolean
    panelHost?: boolean
  }
}

/** Has the agent been handed work it has not answered yet? Updating would cut it off. */
export async function agentBusy(serverId: string) {
  const row = await db
    .from('server_jobs')
    .where('server_id', serverId)
    .whereIn('status', ['pending', 'sent'])
    .where('expires_at', '>', DateTime.now().toSQL({ includeOffset: false })!)
    .first()
  return Boolean(row)
}

/**
 * From the scheduler: move agents that are older than the panel to its
 * version, a few at a time. A server that failed is tried again later.
 */
export async function updateAgents(now = DateTime.now()) {
  const { updateAgents: on } = await updateSettings()
  if (!runningVersion() || !on) return 0
  if (inProgress(await updateStatus(), now)) return 0
  const servers = await Server.query()
    .whereNotNull('enrolled_at')
    .whereNull('disabled_at')
    .orderBy('name')
  const behind = servers.filter((s) => {
    const facts = factsOf(s)
    return (
      s.status === 'online' && facts.agentUpdate && !facts.panelHost && agentBehind(s.agentVersion)
    )
  })
  if (!behind.length) return 0
  const since = now.minus({ hours: AGENT_RETRY_HOURS }).toUTC().toSQL({ includeOffset: false })!
  const recent = await Operation.query()
    .where('name', 'server.agent.update')
    .where('created_at', '>=', since)
  const tried = new Set(recent.map((o) => (JSON.parse(o.input) as { serverId: string }).serverId))
  const { default: engine } = await import('#services/operation_engine')
  const { systemActor } = await import('#services/actor')
  let started = 0
  for (const server of behind) {
    if (started >= AGENTS_PER_TICK) break
    if (tried.has(server.id) || (await agentBusy(server.id))) continue
    try {
      await engine.request(
        'server.agent.update',
        { serverId: server.id },
        { ...systemActor, name: 'Updates' }
      )
      started++
    } catch (error) {
      logger.error({ err: error, server: server.id }, 'could not start agent update')
    }
  }
  return started
}
