import { randomBytes } from 'node:crypto'
import Addon, { type AddonSecrets } from '#models/addon'
import AddonLink from '#models/addon_link'
import { slugify } from '#services/builds'
import { runOnServer } from '#services/server_jobs'
import { tenantArg } from '#services/customer_limits'

/**
 * Add-ons (M10): managed databases, caches and S3-compatible storage that
 * run as containers on a server's private "rootadmin" network. Nothing is
 * published on the host; linked projects get connection variables at
 * deploy time. The agent picks images and data paths from its own table.
 */

export const ADDON_KINDS = {
  postgres: { label: 'PostgreSQL', versions: ['18', '17', '16'], port: 5432 },
  mysql: { label: 'MySQL', versions: ['8.4'], port: 3306 },
  mariadb: { label: 'MariaDB', versions: ['11.8'], port: 3306 },
  redis: { label: 'Redis', versions: ['8'], port: 6379 },
  valkey: { label: 'Valkey', versions: ['8'], port: 6379 },
  s3: { label: 'S3 storage (Garage)', versions: ['2.2'], port: 3900 },
} as const

export type AddonKind = keyof typeof ADDON_KINDS
export const KIND_NAMES = Object.keys(ADDON_KINDS) as AddonKind[]
export const isKind = (k: string): k is AddonKind => k in ADDON_KINDS

/** Optional prefix for linked variables, e.g. CACHE gives CACHE_REDIS_URL. */
export const PREFIX = /^[A-Z][A-Z0-9_]{0,38}$/

/** Health check, first runs and image pulls can take a while. */
export const ADDON_TIMEOUT_MS = 16 * 60_000

const hex = (bytes: number) => randomBytes(bytes).toString('hex')

export function generateSecrets(kind: AddonKind): AddonSecrets {
  switch (kind) {
    case 'postgres':
    case 'redis':
    case 'valkey':
      return { password: hex(24) }
    case 'mysql':
    case 'mariadb':
      return { password: hex(24), rootPassword: hex(24) }
    case 's3':
      return {
        accessKey: `GK${hex(12)}`,
        secretKey: hex(32),
        adminToken: hex(24),
        rpcSecret: hex(32),
      }
  }
}

export async function uniqueAddonSlug(name: string) {
  const base = slugify(name).slice(0, 30).replace(/-+$/, '') || 'addon'
  for (let i = 1; i < 100; i++) {
    const slug = i === 1 ? base : `${base}-${i}`
    if (!(await Addon.findBy('slug', slug))) return slug
  }
  throw new Error('Could not find a free add-on name; choose another name')
}

/** Login and database (bucket for s3) for a new add-on. */
export function namesFor(kind: AddonKind, slug: string) {
  if (kind === 'redis' || kind === 'valkey') return { username: null, database: null }
  if (kind === 's3') return { username: null, database: slug.length < 3 ? `${slug}-data` : slug }
  const db = slug.replace(/-/g, '_')
  return { username: 'app', database: /^[0-9]/.test(db) ? `db_${db}` : db }
}

/** The region name the Garage add-on is configured with. */
export const GARAGE_REGION = 'garage'

/** The variable names an add-on gives a project, before the prefix. */
export function envNames(kind: AddonKind): string[] {
  if (kind === 's3') {
    return ['S3_ENDPOINT', 'S3_REGION', 'S3_BUCKET', 'S3_ACCESS_KEY_ID', 'S3_SECRET_ACCESS_KEY']
  }
  return kind === 'redis' || kind === 'valkey' ? ['REDIS_URL'] : ['DATABASE_URL']
}

const withPrefix = (prefix: string, name: string) => (prefix ? `${prefix}_${name}` : name)

/** Connection variables for apps on the private network. */
export function connectionEnv(addon: Addon, prefix = ''): Record<string, string> {
  const s = addon.revealSecrets()
  const host = `${addon.container}:${addon.port}`
  const pw = encodeURIComponent(s.password ?? '')
  let vars: Record<string, string>
  switch (addon.kind as AddonKind) {
    case 'postgres':
      vars = { DATABASE_URL: `postgres://${addon.username}:${pw}@${host}/${addon.database}` }
      break
    case 'mysql':
    case 'mariadb':
      vars = { DATABASE_URL: `mysql://${addon.username}:${pw}@${host}/${addon.database}` }
      break
    case 'redis':
    case 'valkey':
      vars = { REDIS_URL: `redis://default:${pw}@${host}` }
      break
    case 's3':
      vars = {
        S3_ENDPOINT: `http://${host}`,
        S3_REGION: GARAGE_REGION,
        S3_BUCKET: addon.database ?? '',
        S3_ACCESS_KEY_ID: s.accessKey ?? '',
        S3_SECRET_ACCESS_KEY: s.secretKey ?? '',
      }
      break
    default:
      vars = {}
  }
  return Object.fromEntries(Object.entries(vars).map(([k, v]) => [withPrefix(prefix, k), v]))
}

/** Variables from every running add-on linked to a project. */
export async function linkedEnv(projectId: string): Promise<Record<string, string>> {
  const links = await AddonLink.query().where('project_id', projectId).orderBy('id')
  const env: Record<string, string> = {}
  for (const link of links) {
    const addon = await Addon.find(link.addonId)
    if (addon) Object.assign(env, connectionEnv(addon, link.prefix))
  }
  return env
}

/** Start (or restart) the add-on on its server and record the outcome. */
export async function provision(addon: Addon, operationId: string, recreate: boolean) {
  const s = addon.revealSecrets()
  addon.merge({ status: 'creating', lastError: null, operationId })
  await addon.save()
  try {
    const result = await runOnServer(
      addon.serverId,
      'addon.run',
      {
        name: addon.container,
        kind: addon.kind,
        version: addon.version,
        user: addon.username ?? '',
        database: addon.database ?? '',
        password: s.password ?? '',
        rootPassword: s.rootPassword ?? '',
        accessKey: s.accessKey ?? '',
        secretKey: s.secretKey ?? '',
        adminToken: s.adminToken ?? '',
        rpcSecret: s.rpcSecret ?? '',
        limits: { memoryMb: addon.memoryMb ?? 0, cpus: 0 },
        recreate,
        ...(await tenantArg(addon.customerId)),
      },
      operationId,
      ADDON_TIMEOUT_MS
    )
    addon.status = 'running'
    await addon.save()
    return result
  } catch (error) {
    addon.merge({ status: 'failed', lastError: String((error as Error).message).slice(0, 1000) })
    await addon.save()
    throw error
  }
}
