import env from '#start/env'
import { safeRequest } from '#services/safe_http'

/**
 * Client for the OSV vulnerability database (https://osv.dev), used by the
 * dependency and image checks (M15 part 4). Only package names, versions and
 * ecosystems are sent; nothing about the project, its code or its servers.
 * OSV_API_URL can point at a mirror. Requests go through the SSRF-guarded
 * client. Advisory details are cached in memory for a few hours.
 */

export type Pkg = [ecosystem: string, name: string, version: string]
export type Severity = 'critical' | 'high' | 'medium' | 'low' | 'unknown'
export const SEVERITIES: Severity[] = ['critical', 'high', 'medium', 'low', 'unknown']

export interface Advisory {
  id: string
  aliases: string[]
  summary: string | null
  severity: Severity
  score: number | null
  /** Fixed versions by "ecosystem\0name". */
  fixed: Record<string, string[]>
}

export interface Transport {
  post(path: string, body: unknown): Promise<unknown>
  get(path: string): Promise<unknown>
}

const BATCH = 1000
/** Advisories whose details are fetched per scan; the rest show as their id. */
export const MAX_DETAILS = 300
const CACHE_MS = 6 * 60 * 60 * 1000

export function osvBase() {
  return (env.get('OSV_API_URL') ?? 'https://api.osv.dev').replace(/\/+$/, '')
}

async function json(res: { status: number; body: string; truncated: boolean }, what: string) {
  if (res.status !== 200) throw new Error(`OSV answered ${res.status} for ${what}`)
  if (res.truncated) throw new Error(`OSV answer for ${what} was too large`)
  return JSON.parse(res.body) as unknown
}

export const httpTransport: Transport = {
  async post(path, body) {
    const payload = JSON.stringify(body)
    const res = await safeRequest(osvBase() + path, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': String(Buffer.byteLength(payload)),
        'User-Agent': 'RootAdmin-Scanner/1',
      },
      body: payload,
      timeoutMs: 30_000,
      maxBytes: 8 * 1024 * 1024,
    })
    return json(res, path)
  },
  async get(path) {
    const res = await safeRequest(osvBase() + path, {
      headers: { 'User-Agent': 'RootAdmin-Scanner/1' },
      timeoutMs: 15_000,
      maxBytes: 4 * 1024 * 1024,
    })
    return json(res, path)
  },
}

let transport: Transport = httpTransport
/** For tests. */
export function useTransport(t: Transport | null) {
  transport = t ?? httpTransport
  cache.clear()
}

/** Advisory ids that affect each package, in the same order. */
export async function affecting(pkgs: Pkg[]): Promise<string[][]> {
  const out: string[][] = []
  for (let i = 0; i < pkgs.length; i += BATCH) {
    const chunk = pkgs.slice(i, i + BATCH)
    const reply = (await transport.post('/v1/querybatch', {
      queries: chunk.map(([ecosystem, name, version]) => ({
        package: { ecosystem, name },
        version,
      })),
    })) as { results?: { vulns?: { id?: unknown }[] }[] }
    const results = reply.results ?? []
    if (results.length !== chunk.length) throw new Error('OSV returned an unexpected answer')
    for (const r of results) {
      out.push(
        (r.vulns ?? [])
          .map((v) => (typeof v.id === 'string' ? v.id : ''))
          .filter((id) => /^[A-Za-z0-9._:-]{1,100}$/.test(id))
      )
    }
  }
  return out
}

const cache = new Map<string, { at: number; advisory: Advisory }>()

/** Details of one advisory (cached). */
export async function advisory(id: string): Promise<Advisory> {
  const hit = cache.get(id)
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.advisory
  const raw = (await transport.get(`/v1/vulns/${encodeURIComponent(id)}`)) as OsvVuln
  const a = toAdvisory(id, raw)
  cache.set(id, { at: Date.now(), advisory: a })
  if (cache.size > 5000) cache.delete(cache.keys().next().value!)
  return a
}

interface OsvVuln {
  id?: string
  aliases?: string[]
  summary?: string
  details?: string
  severity?: { type?: string; score?: string }[]
  database_specific?: { severity?: string }
  affected?: {
    package?: { ecosystem?: string; name?: string }
    severity?: { type?: string; score?: string }[]
    ranges?: { events?: { fixed?: string }[] }[]
    ecosystem_specific?: { severity?: string; urgency?: string }
  }[]
}

const WORDS: Record<string, Severity> = {
  critical: 'critical',
  high: 'high',
  important: 'high',
  moderate: 'medium',
  medium: 'medium',
  low: 'low',
  negligible: 'low',
}

export function fromScore(score: number): Severity {
  if (score >= 9) return 'critical'
  if (score >= 7) return 'high'
  if (score >= 4) return 'medium'
  if (score > 0) return 'low'
  return 'unknown'
}

export function toAdvisory(id: string, v: OsvVuln): Advisory {
  let severity: Severity = 'unknown'
  let score: number | null = null
  const all = [...(v.severity ?? []), ...(v.affected ?? []).flatMap((a) => a.severity ?? [])]
  for (const s of all) {
    if (s.type === 'CVSS_V3' && s.score) {
      const n = cvss3(s.score)
      if (n !== null && (score === null || n > score)) score = n
    }
  }
  if (score !== null) severity = fromScore(score)
  if (severity === 'unknown') {
    const words = [
      v.database_specific?.severity,
      ...all.filter((s) => s.type === 'Ubuntu').map((s) => s.score),
      ...(v.affected ?? []).map((a) => a.ecosystem_specific?.severity),
    ]
    for (const w of words) {
      const hit = WORDS[String(w ?? '').toLowerCase()]
      if (hit) {
        severity = hit
        break
      }
    }
  }
  const fixed: Record<string, string[]> = {}
  for (const a of v.affected ?? []) {
    const key = `${a.package?.ecosystem ?? ''}\0${a.package?.name ?? ''}`
    for (const r of a.ranges ?? []) {
      for (const e of r.events ?? []) {
        if (e.fixed && !(fixed[key] ??= []).includes(e.fixed)) fixed[key].push(e.fixed)
      }
    }
  }
  const summary = (v.summary || v.details?.split('\n')[0] || '').slice(0, 200) || null
  return {
    id: v.id ?? id,
    aliases: (v.aliases ?? []).filter((x) => typeof x === 'string').slice(0, 5),
    summary,
    severity,
    score,
    fixed,
  }
}

const roundUp = (n: number) => {
  const i = Math.round(n * 100000)
  return i % 10000 === 0 ? i / 100000 : (Math.floor(i / 10000) + 1) / 10
}

/** CVSS v3.x base score from a vector such as CVSS:3.1/AV:N/AC:L/... */
export function cvss3(vector: string): number | null {
  const m = Object.fromEntries(
    vector
      .split('/')
      .slice(1)
      .map((p) => p.split(':') as [string, string])
  )
  const W: Record<string, Record<string, number>> = {
    AV: { N: 0.85, A: 0.62, L: 0.55, P: 0.2 },
    AC: { L: 0.77, H: 0.44 },
    UI: { N: 0.85, R: 0.62 },
    C: { H: 0.56, L: 0.22, N: 0 },
    I: { H: 0.56, L: 0.22, N: 0 },
    A: { H: 0.56, L: 0.22, N: 0 },
  }
  if (!vector.startsWith('CVSS:3') || !['U', 'C'].includes(m.S)) return null
  const changed = m.S === 'C'
  const pr = { N: 0.85, L: changed ? 0.68 : 0.62, H: changed ? 0.5 : 0.27 }[m.PR as 'N' | 'L' | 'H']
  const vals = ['AV', 'AC', 'UI', 'C', 'I', 'A'].map((k) => W[k][m[k]])
  if (pr === undefined || vals.some((x) => x === undefined)) return null
  const [av, ac, ui, c, i, a] = vals
  const iss = 1 - (1 - c) * (1 - i) * (1 - a)
  const impact = changed ? 7.52 * (iss - 0.029) - 3.25 * (iss - 0.02) ** 15 : 6.42 * iss
  if (impact <= 0) return 0
  const exploit = 8.22 * av * ac * pr * ui
  return changed
    ? roundUp(Math.min(1.08 * (impact + exploit), 10))
    : roundUp(Math.min(impact + exploit, 10))
}
