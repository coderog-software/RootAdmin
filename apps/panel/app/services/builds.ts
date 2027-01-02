import { createHmac, timingSafeEqual } from 'node:crypto'
import { DateTime } from 'luxon'
import db from '@adonisjs/lucid/services/db'
import Build from '#models/build'
import Project from '#models/project'
import logger from '@adonisjs/core/services/logger'
import { runOnServer } from '#services/server_jobs'
import { recordInventory } from '#services/vuln_scan'
import { assertActive, inContainers, tenantArg } from '#services/customer_limits'

/**
 * Git and builds (M7). The panel keeps projects and build records; the
 * agent on the project's server clones the repo and runs `docker build`.
 * Source code never passes through the panel.
 */

/**
 * How a project builds and runs (M19). 'auto': native when the server can;
 * 'compose': the repository's own Docker Compose file, as one stack.
 */
export const PROJECT_RUNTIMES = ['auto', 'native', 'docker', 'compose'] as const
export type ProjectRuntime = (typeof PROJECT_RUNTIMES)[number]

/** A compose project runs its repository's own compose file. */
export const isCompose = (project: Project) => !project.app && project.runtime === 'compose'

/**
 * Catalogue apps and compose stacks run one copy in production only: their
 * data volumes are not shared between copies, servers or previews.
 */
export const oneCopy = (project: Project) => !!project.app || isCompose(project)

/** What a one-copy project is, for error messages. */
export const oneCopyKind = (project: Project) =>
  project.app ? 'a catalogue app' : 'a Docker Compose stack'

/** The agent's build engine for a project: '' lets the server choose. */
export const engineFor = (project: Project) =>
  isCompose(project)
    ? 'compose'
    : project.app || project.runtime === 'docker'
      ? 'docker'
      : project.runtime === 'native'
        ? 'native'
        : ''

/** The compose file of a compose project: a relative path, no "..". */
export const COMPOSE_FILE = /^(?!.*(^|\/)\.\.?(\/|$))[A-Za-z0-9._-]+(\/[A-Za-z0-9._-]+)*$/

/** A compose service name, as Docker Compose allows it (lower case). */
export const COMPOSE_SERVICE = /^[a-z0-9][a-z0-9_-]{0,62}$/

export const BUILD_TIMEOUT_MS = 30 * 60_000

// https only, no credentials in the URL, a host and a path.
export function normalizeRepoUrl(raw: string): string | null {
  let u: URL
  try {
    u = new URL(raw.trim())
  } catch {
    return null
  }
  if (u.protocol !== 'https:' || u.username || u.password || u.search || u.hash) return null
  if (!u.hostname.includes('.') || u.pathname.length < 2) return null
  return `https://${u.host}${u.pathname.replace(/\/+$/, '')}`
}

// Git ref names we accept: no leading dash, no "..", no spaces or control chars.
export const BRANCH = /^(?!-)(?!.*\.\.)(?!.*\/\/)[A-Za-z0-9._/-]{1,200}(?<![/.])$/

// Relative sub-directory with safe segments only.
export const ROOT_DIR = /^$|^(?!.*(^|\/)\.\.?(\/|$))[A-Za-z0-9._-]+(\/[A-Za-z0-9._-]+)*$/

export const COMMIT = /^[0-9a-f]{40}([0-9a-f]{24})?$/

export function slugify(name: string) {
  const s = name
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 30)
  return s || 'project'
}

export async function uniqueSlug(name: string) {
  const base = slugify(name)
  for (let i = 1; i < 100; i++) {
    const slug = i === 1 ? base : `${base}-${i}`
    if (!(await Project.findBy('slug', slug))) return slug
  }
  throw new Error('Could not find a free project slug; choose another name')
}

/** Run one build on the project's server. Records the outcome on the build. */
export async function runBuild(
  project: Project,
  opts: {
    operationId: string
    trigger: 'manual' | 'webhook'
    branch?: string | null
    commit?: string | null
    triggeredById?: number | null
  }
) {
  await assertActive(project)
  if (project.app) {
    throw new Error(
      `${project.name} runs a catalogue app, which has no code to build; redeploy it instead`
    )
  }
  const last = await db.from('builds').where('project_id', project.id).max('number as n').first()
  const build = await Build.create({
    projectId: project.id,
    number: Number(last?.n ?? 0) + 1,
    status: 'running',
    trigger: opts.trigger,
    branch: opts.branch ?? project.branch,
    commitSha: opts.commit ?? null,
    operationId: opts.operationId,
    triggeredById: opts.triggeredById ?? null,
    startedAt: DateTime.now(),
  })
  const image = `rootadmin/${project.slug}:${build.number}`
  try {
    const out = (await runOnServer(
      project.serverId,
      'build.run',
      {
        buildId: build.id,
        repoUrl: project.repoUrl,
        branch: build.branch,
        commit: opts.commit ?? '',
        token: project.revealGitToken() ?? '',
        rootDir: project.rootDir,
        image,
        // A customer isolated in containers always builds with Docker, and so
        // does a project on several servers: they pull its image.
        engine:
          !isCompose(project) && (project.nodes || (await inContainers(project.customerId)))
            ? 'docker'
            : engineFor(project),
        ...(isCompose(project)
          ? {
              composeFile: project.composeFile ?? '',
              composeService: project.composeService ?? '',
            }
          : {}),
        ...(await tenantArg(project.customerId)),
      },
      opts.operationId,
      BUILD_TIMEOUT_MS
    )) as {
      commit?: string
      message?: string
      framework?: string
      image?: string
      inventory?: unknown
    } | null
    build.merge({
      status: 'succeeded',
      commitSha: out?.commit ?? build.commitSha,
      commitMessage: out?.message?.slice(0, 300) ?? null,
      framework: out?.framework ?? null,
      image: out?.image ?? image,
      finishedAt: DateTime.now(),
    })
    await build.save()
    // What the build contains, for vulnerability checks (M15). Never fails the build.
    try {
      await recordInventory(build, out?.inventory)
    } catch (error) {
      logger.warn({ err: error, build: build.id }, 'could not store the package list')
    }
    return build
  } catch (error) {
    build.merge({
      status: 'failed',
      error: String((error as Error).message).slice(0, 1000),
      finishedAt: DateTime.now(),
    })
    await build.save()
    throw error
  }
}

/** The live log of a build: the output of its agent job. */
export async function buildLog(build: Build): Promise<string> {
  if (!build.operationId) return ''
  const row = await db
    .from('server_jobs')
    .where('operation_id', build.operationId)
    .where('kind', 'build.run')
    .select('log')
    .orderBy('created_at', 'desc')
    .first()
  return row?.log ?? ''
}

export type Push = { provider: string; branch: string; commit: string | null; deleted: boolean }

/**
 * Verify a push webhook and read the branch and commit from it.
 * GitHub and Gitea/Forgejo sign the body with HMAC-SHA256; GitLab sends
 * the shared secret in a header. Returns null when the request is not
 * authentic. Comparisons are constant-time.
 */
export function verifyPush(
  headers: Record<string, string | undefined>,
  rawBody: string,
  secret: string
): Push | { ping: true; provider: string } | null {
  const mac = createHmac('sha256', secret).update(rawBody).digest('hex')
  const same = (a: string, b: string) => {
    const x = Buffer.from(a)
    const y = Buffer.from(b)
    return x.length === y.length && timingSafeEqual(x, y)
  }

  let provider: string
  let event: string | undefined
  if (headers['x-gitea-signature'] || headers['x-forgejo-signature']) {
    const sig = headers['x-forgejo-signature'] ?? headers['x-gitea-signature']!
    if (!same(sig.toLowerCase(), mac)) return null
    provider = 'gitea'
    event = headers['x-forgejo-event'] ?? headers['x-gitea-event']
  } else if (headers['x-hub-signature-256']) {
    if (!same(headers['x-hub-signature-256'].toLowerCase(), `sha256=${mac}`)) return null
    provider = 'github'
    event = headers['x-github-event']
  } else if (headers['x-gitlab-token']) {
    if (!same(headers['x-gitlab-token'], secret)) return null
    provider = 'gitlab'
    event = headers['x-gitlab-event'] === 'Push Hook' ? 'push' : headers['x-gitlab-event']
  } else {
    return null
  }

  if (event === 'ping') return { ping: true, provider }
  if (event !== 'push') return { ping: true, provider }

  let body: { ref?: unknown; after?: unknown; checkout_sha?: unknown; deleted?: unknown }
  try {
    body = JSON.parse(rawBody)
  } catch {
    return null
  }
  const ref = typeof body.ref === 'string' ? body.ref : ''
  if (!ref.startsWith('refs/heads/')) return { ping: true, provider }
  const sha = [body.checkout_sha, body.after].find(
    (v): v is string => typeof v === 'string' && COMMIT.test(v)
  )
  const deleted = body.deleted === true || /^0+$/.test(String(body.after ?? ''))
  return {
    provider,
    branch: ref.slice('refs/heads/'.length),
    commit: deleted ? null : (sha ?? null),
    deleted,
  }
}
