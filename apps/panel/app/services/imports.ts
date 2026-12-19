import env from '#start/env'
import { safeRequest } from '#services/safe_http'
import { BRANCH, ROOT_DIR, normalizeRepoUrl } from '#services/builds'

/**
 * Imports from Vercel and Netlify (M18). The panel reads a project's Git
 * repository, branch, root directory, domains and environment variables
 * with an API token the person gives for this one request. The token is
 * never stored: operations keep it encrypted in their input, like any
 * sensitive field, and it is only sent to the provider's API.
 *
 * Values a provider will not reveal (Vercel "sensitive" variables, Netlify
 * secrets) are listed by name so the person can set them by hand.
 */

export const PROVIDERS = ['vercel', 'netlify'] as const
export type Provider = (typeof PROVIDERS)[number]

/** Most projects read from one account. */
export const MAX_SOURCES = 500
/** Most variables carried over per project. */
const MAX_VARS = 200

export type ImportVar = {
  key: string
  production: string | null
  preview: string | null
}

export type ImportSource = {
  provider: Provider
  id: string
  name: string
  /** null when the project is not connected to a Git repository we can clone. */
  repoUrl: string | null
  branch: string
  rootDir: string
  framework: string | null
  domains: string[]
  vars: ImportVar[]
  /** Variables whose values the provider keeps hidden; set them by hand. */
  hidden: string[]
  /** Variables left out on purpose (branch-only values, system variables). */
  skipped: string[]
  notes: string[]
}

type Transport = (
  url: string,
  headers: Record<string, string>
) => Promise<{ status: number; body: string }>

const httpTransport: Transport = async (url, headers) => {
  const res = await safeRequest(url, {
    headers: { 'Accept': 'application/json', 'User-Agent': 'RootAdmin-Import/1', ...headers },
    timeoutMs: 20_000,
    maxBytes: 8 * 1024 * 1024,
    // A mirror the admin configured may be on a private network.
    privateOk: overridden(url),
  })
  if (res.truncated) throw new Error('The provider answer was too large')
  return { status: res.status, body: res.body }
}

let transport: Transport = httpTransport
/** For tests. */
export function useImportTransport(t: Transport | null) {
  transport = t ?? httpTransport
}

function baseOf(provider: Provider) {
  const configured =
    provider === 'vercel' ? env.get('IMPORT_VERCEL_API_URL') : env.get('IMPORT_NETLIFY_API_URL')
  const fallback = provider === 'vercel' ? 'https://api.vercel.com' : 'https://api.netlify.com'
  return (configured ?? fallback).replace(/\/+$/, '')
}

function overridden(url: string) {
  return !url.startsWith('https://api.vercel.com/') && !url.startsWith('https://api.netlify.com/')
}

async function getJson(provider: Provider, path: string, token: string): Promise<any> {
  const { status, body } = await transport(baseOf(provider) + path, {
    Authorization: `Bearer ${token}`,
  })
  const label = provider === 'vercel' ? 'Vercel' : 'Netlify'
  if (status === 401 || status === 403) {
    throw new Error(`${label} refused the token (HTTP ${status}); check it and its team access`)
  }
  if (status === 404) return null
  if (status !== 200) throw new Error(`${label} answered HTTP ${status}`)
  try {
    return JSON.parse(body)
  } catch {
    throw new Error(`${label} sent an answer that is not JSON`)
  }
}

const q = (params: Record<string, string | number | undefined>) => {
  const s = new URLSearchParams()
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== '') s.set(k, String(v))
  const out = s.toString()
  return out ? `?${out}` : ''
}

const HOST = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/
const ENV_KEY = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/

function cleanDomains(names: unknown[], drop: RegExp) {
  const out: string[] = []
  for (const n of names) {
    const host = String(n ?? '').toLowerCase()
    if (HOST.test(host) && !drop.test(host) && !out.includes(host)) out.push(host)
  }
  return out
}

function finish(s: ImportSource): ImportSource {
  if (!ROOT_DIR.test(s.rootDir)) {
    s.notes.push(`Root directory "${s.rootDir}" is not supported; using the repository root`)
    s.rootDir = ''
  }
  if (!BRANCH.test(s.branch)) {
    s.notes.push(`Branch "${s.branch}" is not supported; using main`)
    s.branch = 'main'
  }
  if (!s.repoUrl) s.notes.push('Not connected to a Git repository, so it cannot be imported')
  if (s.vars.length > MAX_VARS) {
    s.skipped.push(...s.vars.slice(MAX_VARS).map((v) => v.key))
    s.vars = s.vars.slice(0, MAX_VARS)
  }
  return s
}

/* ---------------------------------------------------------------- Vercel */

function vercelRepo(link: any): string | null {
  if (!link || typeof link !== 'object') return null
  let url: string | null = null
  if (link.type === 'github' && link.org && link.repo)
    url = `https://github.com/${link.org}/${link.repo}`
  if (link.type === 'gitlab') {
    url =
      link.projectUrl ??
      (link.projectNamespace && link.projectName
        ? `https://gitlab.com/${link.projectNamespace}/${link.projectName}`
        : null)
  }
  if (link.type === 'bitbucket' && link.owner && link.slug) {
    url = `https://bitbucket.org/${link.owner}/${link.slug}`
  }
  return url ? normalizeRepoUrl(String(url)) : null
}

async function vercelProjects(token: string, teamId?: string) {
  const out: any[] = []
  let from: string | undefined
  for (let page = 0; page < 10 && out.length < MAX_SOURCES; page++) {
    const body = await getJson('vercel', `/v10/projects${q({ limit: 100, teamId, from })}`, token)
    const list = Array.isArray(body) ? body : (body?.projects ?? [])
    out.push(...list)
    const next = body?.pagination?.next
    if (!next || !list.length) break
    from = String(next)
  }
  return out.slice(0, MAX_SOURCES)
}

async function vercelSource(p: any, token: string, teamId: string | undefined, values: boolean) {
  const id = String(p.id)
  const s: ImportSource = {
    provider: 'vercel',
    id,
    name: String(p.name ?? id),
    repoUrl: vercelRepo(p.link),
    branch: String(p.link?.productionBranch || 'main'),
    rootDir: String(p.rootDirectory ?? '').replace(/^\.?\/+|\/+$/g, ''),
    framework: p.framework ?? null,
    domains: [],
    vars: [],
    hidden: [],
    skipped: [],
    notes: [
      'Vercel Functions and Edge Middleware run inside the app server, not as separate functions',
    ],
  }
  const domains = await getJson(
    'vercel',
    `/v9/projects/${encodeURIComponent(id)}/domains${q({ production: 'true', redirects: 'false', teamId })}`,
    token
  )
  s.domains = cleanDomains(
    (domains?.domains ?? []).map((d: any) => d.name),
    /\.vercel\.app$/
  )

  const envBody = await getJson(
    'vercel',
    `/v10/projects/${encodeURIComponent(id)}/env${q({ teamId })}`,
    token
  )
  const envs: any[] = Array.isArray(envBody) ? envBody : (envBody?.envs ?? [])
  const byKey = new Map<string, ImportVar>()
  for (const e of envs) {
    const key = String(e.key ?? '')
    if (!ENV_KEY.test(key)) continue
    const targets: string[] = Array.isArray(e.target) ? e.target : [e.target].filter(Boolean)
    const live = targets.filter((t) => t === 'production' || t === 'preview')
    if (!live.length) continue // development only
    if (e.type === 'system' || e.gitBranch) {
      if (!s.skipped.includes(key)) s.skipped.push(key)
      continue
    }
    if (e.type === 'sensitive' || e.type === 'secret') {
      if (!s.hidden.includes(key)) s.hidden.push(key)
      continue
    }
    let value: string | null = null
    if (values) {
      if (e.type === 'plain') value = String(e.value ?? '')
      else {
        // Encrypted values are read one by one (the list endpoint no longer decrypts).
        const one = await getJson(
          'vercel',
          `/v1/projects/${encodeURIComponent(id)}/env/${encodeURIComponent(String(e.id))}${q({ teamId })}`,
          token
        )
        if (one?.decrypted === false || typeof one?.value !== 'string') {
          if (!s.hidden.includes(key)) s.hidden.push(key)
          continue
        }
        value = one.value
      }
    }
    const v = byKey.get(key) ?? { key, production: null, preview: null }
    for (const t of live) v[t as 'production' | 'preview'] = value ?? ''
    byKey.set(key, v)
  }
  s.vars = [...byKey.values()]
  return finish(s)
}

/* --------------------------------------------------------------- Netlify */

async function netlifySites(token: string) {
  const out: any[] = []
  for (let page = 1; page <= 5 && out.length < MAX_SOURCES; page++) {
    const list = await getJson(
      'netlify',
      `/api/v1/sites${q({ filter: 'all', per_page: 100, page })}`,
      token
    )
    if (!Array.isArray(list) || !list.length) break
    out.push(...list)
    if (list.length < 100) break
  }
  return out.slice(0, MAX_SOURCES)
}

async function netlifySource(site: any, token: string, values: boolean) {
  const id = String(site.id ?? site.site_id)
  const build = site.build_settings ?? {}
  const s: ImportSource = {
    provider: 'netlify',
    id,
    name: String(site.name ?? id),
    repoUrl: build.repo_url ? normalizeRepoUrl(String(build.repo_url).replace(/\.git$/, '')) : null,
    branch: String(build.repo_branch || 'main'),
    rootDir: String(build.base ?? '').replace(/^\.?\/+|\/+$/g, ''),
    framework: build.framework ?? null,
    domains: cleanDomains([site.custom_domain, ...(site.domain_aliases ?? [])], /\.netlify\.app$/),
    vars: [],
    hidden: [],
    skipped: [],
    notes: [
      'Netlify Functions, redirects and headers in netlify.toml do not carry over; the site is built as a container',
    ],
  }
  const account = site.account_id ?? site.account_slug
  if (!account) return finish(s)
  const list = await getJson(
    'netlify',
    `/api/v1/accounts/${encodeURIComponent(String(account))}/env${q({ site_id: id })}`,
    token
  )
  for (const e of Array.isArray(list) ? list : []) {
    const key = String(e.key ?? '')
    if (!ENV_KEY.test(key)) continue
    const scopes: string[] = e.scopes ?? ['builds', 'functions', 'runtime']
    if (!scopes.some((x) => x === 'builds' || x === 'functions' || x === 'runtime')) continue
    const vals: any[] = (e.values ?? []).filter((v: any) => v.context !== 'branch')
    const pick = (...contexts: string[]) => {
      for (const c of contexts) {
        const hit = vals.find((v) => v.context === c)
        if (hit) return String(hit.value ?? '')
      }
      return null
    }
    const production = pick('production', 'all')
    const preview = pick('deploy-preview', 'branch-deploy', 'all')
    if (production === null && preview === null) {
      if ((e.values ?? []).length && !s.skipped.includes(key)) s.skipped.push(key)
      continue
    }
    if (e.is_secret) {
      // Netlify only reveals secrets' dev values; the deployed ones stay masked.
      s.hidden.push(key)
      continue
    }
    s.vars.push(
      values
        ? { key, production, preview }
        : {
            key,
            production: production === null ? null : '',
            preview: preview === null ? null : '',
          }
    )
  }
  return finish(s)
}

/* ----------------------------------------------------------------- shared */

/** Projects on the account, with variable names but no values. */
export async function listSources(provider: Provider, token: string, teamId?: string) {
  if (provider === 'vercel') {
    const projects = await vercelProjects(token, teamId)
    const out: ImportSource[] = []
    for (const p of projects) out.push(await vercelSource(p, token, teamId, false))
    return out
  }
  const sites = await netlifySites(token)
  const out: ImportSource[] = []
  for (const site of sites) out.push(await netlifySource(site, token, false))
  return out
}

/** One project with its variable values, read just before it is created here. */
export async function readSource(provider: Provider, token: string, id: string, teamId?: string) {
  if (provider === 'vercel') {
    const p = await getJson(
      'vercel',
      `/v9/projects/${encodeURIComponent(id)}${q({ teamId })}`,
      token
    )
    if (!p) throw new Error(`Vercel project ${id} was not found`)
    return vercelSource(p, token, teamId, true)
  }
  const site = await getJson('netlify', `/api/v1/sites/${encodeURIComponent(id)}`, token)
  if (!site) throw new Error(`Netlify site ${id} was not found`)
  return netlifySource(site, token, true)
}

/** What import.preview returns: names only, never values. */
export function describeSource(s: ImportSource) {
  return {
    id: s.id,
    name: s.name,
    repoUrl: s.repoUrl,
    branch: s.branch,
    rootDir: s.rootDir,
    framework: s.framework,
    domains: s.domains,
    variables: s.vars.map((v) => v.key),
    hidden: s.hidden,
    skipped: s.skipped,
    notes: s.notes,
    importable: !!s.repoUrl,
  }
}
