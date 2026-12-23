import { DateTime } from 'luxon'
import logger from '@adonisjs/core/services/logger'
import Build from '#models/build'
import Deployment from '#models/deployment'
import Project from '#models/project'
import { settings } from '#services/settings'
import {
  type Advisory,
  MAX_DETAILS,
  type Pkg,
  SEVERITIES,
  type Severity,
  advisory,
  affecting,
} from '#services/osv'

/**
 * Dependency and image checks (M15 part 4). The agent lists what a build
 * contains (app packages from lockfiles, OS packages from the image); the
 * panel checks that list against OSV and keeps the result on the build.
 */

export interface Inventory {
  lockfiles: string[]
  app: Pkg[]
  os: string
  osPackages: Pkg[]
  note?: string
}

export interface Finding {
  id: string
  aliases: string[]
  summary: string | null
  severity: Severity
  score: number | null
  ecosystem: string
  name: string
  version: string
  /** Versions that fix it, when the advisory says. */
  fixed: string[]
  layer: 'app' | 'os'
}

export interface ScanResult {
  scannedAt: string
  packages: number
  lockfiles: string[]
  os: string
  note: string | null
  counts: Record<Severity, number>
  /** Most severe first, at most MAX_FINDINGS. */
  findings: Finding[]
  /** Advisories found but not looked up (over MAX_DETAILS). */
  unchecked: number
}

const MAX_FINDINGS = 500
const ORDER = Object.fromEntries(SEVERITIES.map((s, i) => [s, i])) as Record<Severity, number>

export const SCAN_SETTING = 'security.scan_builds'
export const scanBuildsEnabled = () => settings.get<boolean>(SCAN_SETTING, false)

const isPkg = (p: unknown): p is Pkg =>
  Array.isArray(p) && p.length === 3 && p.every((x) => typeof x === 'string' && x.length <= 214)

/** Read and check the inventory the agent sent. Anything malformed is dropped. */
export function parseInventory(raw: unknown): Inventory | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  const list = (v: unknown, max: number) => (Array.isArray(v) ? v.filter(isPkg).slice(0, max) : [])
  return {
    lockfiles: Array.isArray(r.lockfiles)
      ? r.lockfiles.filter((f): f is string => typeof f === 'string').slice(0, 50)
      : [],
    app: list(r.app, 5000),
    os: typeof r.os === 'string' ? r.os.slice(0, 60) : '',
    osPackages: list(r.osPackages, 3000),
    note: typeof r.note === 'string' ? r.note.slice(0, 300) : undefined,
  }
}

export function inventoryOf(build: Build): Inventory | null {
  return build.inventory ? (JSON.parse(build.inventory) as Inventory) : null
}

export function scanOf(build: Build): ScanResult | null {
  return build.scan ? (JSON.parse(build.scan) as ScanResult) : null
}

/** Check a build's packages against OSV and store the result on it. */
export async function scanBuild(build: Build): Promise<ScanResult> {
  const inv = inventoryOf(build)
  if (!inv) {
    throw new Error(
      `Build #${build.number} has no package list (it was made before scanning existed or failed); build again to check it`
    )
  }
  const pkgs: [Pkg, 'app' | 'os'][] = [
    ...inv.app.map((p) => [p, 'app'] as [Pkg, 'app']),
    ...inv.osPackages.map((p) => [p, 'os'] as [Pkg, 'os']),
  ]
  const ids = pkgs.length ? await affecting(pkgs.map(([p]) => p)) : []

  // Look up the details of each advisory once, most-hit first, up to the cap.
  const hits = new Map<string, number>()
  for (const list of ids) for (const id of list) hits.set(id, (hits.get(id) ?? 0) + 1)
  const wanted = [...hits.keys()].sort((a, b) => hits.get(b)! - hits.get(a)!).slice(0, MAX_DETAILS)
  const details = new Map<string, Advisory>()
  for (let i = 0; i < wanted.length; i += 8) {
    const batch = wanted.slice(i, i + 8)
    const got = await Promise.allSettled(batch.map((id) => advisory(id)))
    got.forEach((g, j) => g.status === 'fulfilled' && details.set(batch[j], g.value))
  }

  const findings: Finding[] = []
  pkgs.forEach(([[ecosystem, name, version], layer], i) => {
    for (const id of ids[i] ?? []) {
      const a = details.get(id)
      findings.push({
        id,
        aliases: a?.aliases ?? [],
        summary: a?.summary ?? null,
        severity: a?.severity ?? 'unknown',
        score: a?.score ?? null,
        ecosystem,
        name,
        version,
        fixed: a?.fixed[`${ecosystem}\0${name}`] ?? [],
        layer,
      })
    }
  })
  findings.sort(
    (x, y) =>
      ORDER[x.severity] - ORDER[y.severity] ||
      (y.score ?? 0) - (x.score ?? 0) ||
      x.name.localeCompare(y.name)
  )
  const counts = Object.fromEntries(SEVERITIES.map((s) => [s, 0])) as Record<Severity, number>
  for (const f of findings) counts[f.severity]++

  const result: ScanResult = {
    scannedAt: DateTime.now().toISO()!,
    packages: pkgs.length,
    lockfiles: inv.lockfiles,
    os: inv.os,
    note: inv.note ?? null,
    counts,
    findings: findings.slice(0, MAX_FINDINGS),
    unchecked: Math.max(0, hits.size - wanted.length),
  }
  const before = scanOf(build)
  build.scan = JSON.stringify(result)
  build.scannedAt = DateTime.now()
  await build.save()
  await alertIfWorse(build, before, result)
  return result
}

const serious = (r: ScanResult | null) =>
  new Set(
    (r?.findings ?? [])
      .filter((f) => f.severity === 'critical' || f.severity === 'high')
      .map((f) => `${f.id}:${f.name}`)
  )

/** Alert when a build that is live in production gains critical or high findings. */
async function alertIfWorse(build: Build, before: ScanResult | null, after: ScanResult) {
  const old = serious(before)
  const fresh = [...serious(after)].filter((k) => !old.has(k))
  if (!fresh.length) return
  const live = await Deployment.query()
    .where('build_id', build.id)
    .where('environment', 'production')
    .where('status', 'active')
    .first()
  if (!live) return
  const project = await Project.find(build.projectId)
  const { emit } = await import('#services/alerts')
  await emit(
    'security.vulnerable',
    `project:${build.projectId}`,
    project?.serverId ?? null,
    `${project?.name ?? 'A project'} build #${build.number}: ${fresh.length} new critical or high ${fresh.length === 1 ? 'vulnerability' : 'vulnerabilities'} (${fresh
      .slice(0, 5)
      .map((k) => k.split(':')[0])
      .join(', ')})`
  )
}

/** The build to check for a project: the live production one, else the latest good one. */
export async function buildToScan(projectId: string) {
  const live = await Deployment.query()
    .where('project_id', projectId)
    .where('environment', 'production')
    .where('status', 'active')
    .first()
  if (live) {
    const b = await Build.find(live.buildId)
    if (b) return b
  }
  return Build.query()
    .where('project_id', projectId)
    .where('status', 'succeeded')
    .orderBy('number', 'desc')
    .first()
}

/** After a build: store what it contains and, when turned on, check it. */
export async function recordInventory(build: Build, raw: unknown) {
  const inv = parseInventory(raw)
  if (!inv) return
  build.inventory = JSON.stringify(inv)
  await build.save()
  if (await scanBuildsEnabled()) {
    scanBuild(build).catch((error) =>
      logger.warn({ err: error, build: build.id }, 'vulnerability check after build failed')
    )
  }
}

/**
 * Daily, when automatic checks are on: check every build live in production
 * again, as a project.scan operation so it shows in Operations.
 */
export async function rescanLive() {
  if (!(await scanBuildsEnabled())) return 0
  const { default: engine } = await import('#services/operation_engine')
  const { systemActor } = await import('#services/actor')
  const live = await Deployment.query()
    .where('environment', 'production')
    .where('status', 'active')
    .select('project_id')
  let started = 0
  for (const projectId of new Set(live.map((d) => d.projectId))) {
    await engine.request('project.scan', { projectId }, { ...systemActor, name: 'Scheduler' })
    started++
  }
  return started
}
