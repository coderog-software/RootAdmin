import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { DateTime } from 'luxon'
import db from '@adonisjs/lucid/services/db'
import env from '#start/env'
import { type Role, type Scope, grantableScopes, hasRole } from '#app/access'
import OauthConnection from '#models/oauth_connection'
import OauthToken from '#models/oauth_token'
import User from '#models/user'
import type { Actor } from '#services/actor'
import { type SafeResponse, normalizeHttpUrl, safeRequest } from '#services/safe_http'

/**
 * Browser sign-in for MCP clients (ADR 0052): a small OAuth 2.1 authorization
 * server for one resource, this panel's /mcp. Clients are public (PKCE, no
 * secrets) and identify themselves with a Client ID Metadata Document.
 */

const CODE_SECONDS = 60
const ACCESS_SECONDS = 3600
const REFRESH_DAYS = 60
/** A client that lost our answer may send its old refresh token again at once. */
const REUSE_GRACE_SECONDS = 60
const MAX_DOCUMENT = 16 * 1024
const DOCUMENT_TTL_MS = 5 * 60 * 1000

export const issuer = () => new URL(env.get('APP_URL')).origin
export const resourceUrl = () => `${issuer()}/mcp`
export const resourceMetadataUrl = () => `${issuer()}/.well-known/oauth-protected-resource/mcp`

export const protectedResourceMetadata = () => ({
  resource: resourceUrl(),
  resource_name: 'CodeROG RootAdmin',
  authorization_servers: [issuer()],
  bearer_methods_supported: ['header'],
})

export const authorizationServerMetadata = () => ({
  issuer: issuer(),
  authorization_endpoint: `${issuer()}/oauth/authorize`,
  token_endpoint: `${issuer()}/oauth/token`,
  response_types_supported: ['code'],
  response_modes_supported: ['query'],
  grant_types_supported: ['authorization_code', 'refresh_token'],
  code_challenge_methods_supported: ['S256'],
  token_endpoint_auth_methods_supported: ['none'],
  client_id_metadata_document_supported: true,
  authorization_response_iss_parameter_supported: true,
})

/* ------------------------------------------------------------------ levels */

export const LEVELS = ['read', 'operate', 'full'] as const
export type Level = (typeof LEVELS)[number]

/** The role a connection acts with: its level caps the person's current role. */
export function levelRole(level: string, role: string): Role | null {
  if (!hasRole(role, 'viewer')) return null
  if (level === 'full') return role as Role
  if (level === 'operate') return hasRole(role, 'member') ? 'member' : 'viewer'
  return 'viewer'
}

/** Worked out on every request, so changing someone's role changes their connections too. */
export function levelScopes(level: string, role: string): Scope[] {
  const capped = levelRole(level, role)
  if (!capped) return []
  const all = grantableScopes(capped)
  return level === 'full' ? all : all.filter((s) => s !== 'secrets:write' && s !== 'tools:call')
}

export function levelsFor(role: string): Level[] {
  return hasRole(role, 'member') ? [...LEVELS] : ['read']
}

/* ----------------------------------------------------------------- clients */

export interface OauthClient {
  id: string
  name: string
  redirectUris: string[]
}

type Fetcher = (url: string) => Promise<Pick<SafeResponse, 'status' | 'body' | 'truncated'>>
const fetchDocument: Fetcher = (url) =>
  safeRequest(url, {
    headers: { 'Accept': 'application/json', 'User-Agent': 'RootAdmin/1' },
    timeoutMs: 8000,
    maxBytes: MAX_DOCUMENT,
  })
let fetcher = fetchDocument
const clients = new Map<string, { at: number; client: OauthClient }>()

/** Tests replace the network. */
export function useClientFetcher(f: Fetcher | null) {
  fetcher = f ?? fetchDocument
  clients.clear()
}

const LOOPBACK = ['localhost', '127.0.0.1', '[::1]']

/** Where an app may receive its code: https, or http on the person's own computer. */
export function parseRedirect(value: unknown): URL | null {
  if (typeof value !== 'string' || value.length > 1024 || value.includes('#')) return null
  let url: URL
  try {
    url = new URL(value)
  } catch {
    return null
  }
  if (url.username || url.password) return null
  if (url.protocol === 'https:') return url
  return url.protocol === 'http:' && LOOPBACK.includes(url.hostname) ? url : null
}

export const isLoopback = (uri: string) => LOOPBACK.includes(new URL(uri).hostname)

/** Exact match, except that a loopback address may use any port (RFC 8252, 7.3). */
export function redirectAllowed(client: OauthClient, wanted: string): boolean {
  const url = parseRedirect(wanted)
  if (!url) return false
  if (client.redirectUris.includes(wanted)) return true
  if (url.protocol !== 'http:') return false
  return client.redirectUris.some((r) => {
    const known = parseRedirect(r)
    return (
      known?.protocol === 'http:' &&
      known.hostname === url.hostname &&
      known.pathname === url.pathname &&
      known.search === url.search
    )
  })
}

/** Names come from the app: drop control and direction-changing characters. */
const cleanName = (v: unknown) =>
  typeof v === 'string'
    ? v
        .replace(/[\p{C}\p{Zl}\p{Zp}]/gu, '')
        .trim()
        .slice(0, 80)
    : ''

/** Reads an app's Client ID Metadata Document. Throws a message fit for the page. */
export async function loadClient(clientId: unknown): Promise<OauthClient> {
  const url = typeof clientId === 'string' && clientId.length <= 512 ? clientId : ''
  const normal = url && normalizeHttpUrl(url, { httpsOnly: true })
  // The id must be the plain form of its URL, so one app cannot have two ids.
  if (!normal || normal !== url || new URL(url).pathname === '/') {
    throw new Error('This app does not identify itself in a way RootAdmin supports.')
  }
  const cached = clients.get(url)
  if (cached && Date.now() - cached.at < DOCUMENT_TTL_MS) return cached.client

  const host = new URL(url).hostname
  let res
  try {
    res = await fetcher(url)
  } catch {
    throw new Error(`RootAdmin could not reach ${host} to check the app.`)
  }
  let doc: Record<string, unknown> | null = null
  try {
    if (res.status === 200 && !res.truncated) doc = JSON.parse(res.body)
  } catch {
    // Not JSON: refused below.
  }
  const redirects = Array.isArray(doc?.redirect_uris) ? doc.redirect_uris : []
  const name = cleanName(doc?.client_name)
  if (
    !doc ||
    doc.client_id !== url ||
    !name ||
    (doc.token_endpoint_auth_method !== undefined && doc.token_endpoint_auth_method !== 'none')
  ) {
    throw new Error(`The app details at ${host} are not valid.`)
  }
  const client: OauthClient = {
    id: url,
    name,
    redirectUris: redirects.filter((r): r is string => parseRedirect(r) !== null).slice(0, 50),
  }
  if (clients.size >= 200) clients.delete(clients.keys().next().value!)
  clients.set(url, { at: Date.now(), client })
  return client
}

/* ----------------------------------------------------------- authorization */

export interface AuthorizationRequest {
  client: OauthClient
  redirectUri: string
  state: string | null
  codeChallenge: string
}

/** A request that must be refused on our own page: the way back is not trusted. */
export class UntrustedRequest extends Error {}
/** A request that is refused by sending the person back to the app. */
export class RefusedRequest extends Error {
  constructor(
    public redirectUri: string,
    public state: string | null,
    public code: string,
    message: string
  ) {
    super(message)
  }
}

/** Scheme and host are case-insensitive; a trailing slash is tolerated. */
export function isOurResource(value: unknown): boolean {
  if (typeof value !== 'string') return false
  try {
    return new URL(value).toString().replace(/\/$/, '') === new URL(resourceUrl()).toString()
  } catch {
    return false
  }
}

export async function readAuthorization(
  qs: Record<string, unknown>
): Promise<AuthorizationRequest> {
  let client: OauthClient
  try {
    client = await loadClient(qs.client_id)
  } catch (error) {
    throw new UntrustedRequest((error as Error).message)
  }
  const redirectUri = qs.redirect_uri
  if (typeof redirectUri !== 'string' || !redirectAllowed(client, redirectUri)) {
    throw new UntrustedRequest(`The return address does not belong to ${client.name}.`)
  }
  const state = typeof qs.state === 'string' && qs.state.length <= 2048 ? qs.state : null
  const refuse = (code: string, message: string) =>
    new RefusedRequest(redirectUri, state, code, message)
  if (qs.state !== undefined && state === null) throw refuse('invalid_request', 'Invalid state')
  if (qs.response_type !== 'code') {
    throw refuse('unsupported_response_type', 'response_type must be code')
  }
  if (
    qs.code_challenge_method !== 'S256' ||
    typeof qs.code_challenge !== 'string' ||
    !/^[A-Za-z0-9_-]{43}$/.test(qs.code_challenge)
  ) {
    throw refuse('invalid_request', 'PKCE with S256 is required')
  }
  // This server has one resource, so a client that names none means this one.
  if (qs.resource !== undefined && !isOurResource(qs.resource)) {
    throw refuse('invalid_target', `resource must be ${resourceUrl()}`)
  }
  return { client, redirectUri, state, codeChallenge: qs.code_challenge }
}

/** The app's return address with our answer added. */
export function answerUrl(redirectUri: string, params: Record<string, string | null>) {
  const url = new URL(redirectUri)
  for (const [k, v] of Object.entries({ ...params, iss: issuer() })) {
    if (v !== null) url.searchParams.set(k, v)
  }
  return url.toString()
}

/* ------------------------------------------------------------------ tokens */

const PREFIX = { code: 'rac_', access: 'rao_', refresh: 'rar_' } as const
type Kind = keyof typeof PREFIX
const hash = (v: string) => createHash('sha256').update(v).digest('hex')
const now = () => DateTime.now()

export const isConnectionToken = (v: string) => v.startsWith(PREFIX.access)

async function issue(connectionId: string, kind: Kind, seconds: number, extra: object = {}) {
  const value = PREFIX[kind] + randomBytes(32).toString('base64url')
  await OauthToken.create({
    connectionId,
    kind,
    hash: hash(value),
    expiresAt: now().plus({ seconds }),
    ...extra,
  })
  return value
}

async function find(kind: Kind, value: unknown) {
  if (typeof value !== 'string' || value.length > 200 || !value.startsWith(PREFIX[kind]))
    return null
  return OauthToken.query().where('hash', hash(value)).where('kind', kind).first()
}

/** Marks a code or refresh token used. False when another request was first. */
async function spend(token: OauthToken) {
  const changed: unknown = await db
    .from('oauth_tokens')
    .where('id', token.id)
    .whereNull('used_at')
    .update({ used_at: now().toSQL({ includeOffset: false }) })
  return Number(Array.isArray(changed) ? changed[0] : changed) > 0
}

const sql = (d: DateTime) => d.toSQL({ includeOffset: false })!

/** The person said yes: remember the connection and make its one-time code. */
export async function allow(user: User, req: AuthorizationRequest, level: Level) {
  // Codes nobody collected leave connections that never started.
  await OauthConnection.query()
    .whereNull('activated_at')
    .where('created_at', '<', sql(now().minus({ days: 1 })))
    .delete()
  const connection = await OauthConnection.create({
    userId: user.id,
    clientId: req.client.id,
    clientName: req.client.name,
    level,
  })
  const code = await issue(connection.id, 'code', CODE_SECONDS, {
    redirectUri: req.redirectUri,
    codeChallenge: req.codeChallenge,
  })
  return { connection, code }
}

export class TokenError extends Error {
  constructor(
    public code: 'invalid_request' | 'invalid_grant' | 'invalid_target' | 'unsupported_grant_type',
    message: string
  ) {
    super(message)
  }
}

/** Ends a connection: its tokens stop working at once. */
export async function disconnect(connection: OauthConnection) {
  connection.revokedAt = now()
  await connection.save()
  await OauthToken.query().where('connection_id', connection.id).delete()
}

/** The person behind a connection, while both may still be used. */
async function activeOwner(connection: OauthConnection | null) {
  if (!connection || connection.revokedAt) return null
  const user = await User.find(connection.userId)
  return user && user.canSignIn && !user.isTenant ? user : null
}

export interface TokenAnswer {
  connection: OauthConnection
  user: User
  started: boolean
  body: {
    access_token: string
    token_type: 'Bearer'
    expires_in: number
    refresh_token: string
  }
}

const expired = () => new TokenError('invalid_grant', 'The code or refresh token is not valid')

/** POST /oauth/token. `onReuse` hears about a connection ended because a token was replayed. */
export async function exchange(
  form: Record<string, unknown>,
  onReuse: (c: OauthConnection, user: User | null) => Promise<unknown>
): Promise<TokenAnswer> {
  if (form.resource !== undefined && !isOurResource(form.resource)) {
    throw new TokenError('invalid_target', `resource must be ${resourceUrl()}`)
  }
  let kind: 'code' | 'refresh'
  if (form.grant_type === 'authorization_code') kind = 'code'
  else if (form.grant_type === 'refresh_token') kind = 'refresh'
  else {
    throw new TokenError('unsupported_grant_type', 'Use authorization_code or refresh_token')
  }
  if (typeof form.client_id !== 'string') {
    throw new TokenError('invalid_request', 'client_id is required')
  }

  const token = await find(kind, kind === 'code' ? form.code : form.refresh_token)
  const connection = token && (await OauthConnection.find(token.connectionId))
  if (!token || !connection || connection.clientId !== form.client_id) throw expired()
  if (kind === 'code') {
    const verifier = typeof form.code_verifier === 'string' ? form.code_verifier : ''
    const challenge = createHash('sha256').update(verifier).digest('base64url')
    if (
      !/^[A-Za-z0-9._~-]{43,128}$/.test(verifier) ||
      !timingSafeEqual(Buffer.from(challenge), Buffer.from(token.codeChallenge!)) ||
      form.redirect_uri !== token.redirectUri
    ) {
      throw expired()
    }
  }

  const user = await activeOwner(connection)
  if (token.usedAt || (token.expiresAt > now() && user && !(await spend(token)))) {
    // Used twice: someone else may hold it, so end the connection (OAuth 2.1, 4.1.3 and 4.3.1).
    await token.refresh()
    const age = token.usedAt ? now().diff(token.usedAt).as('seconds') : 0
    if (kind === 'code' || age > REUSE_GRACE_SECONDS) {
      await disconnect(connection)
      await onReuse(connection, user)
    }
    throw expired()
  }
  if (token.expiresAt <= now() || !user) throw expired()

  await OauthToken.query()
    .where('connection_id', connection.id)
    .where('expires_at', '<', sql(now()))
    .delete()
  const started = !connection.activatedAt
  if (started) {
    connection.activatedAt = now()
    await connection.save()
  }
  return {
    connection,
    user,
    started,
    body: {
      access_token: await issue(connection.id, 'access', ACCESS_SECONDS),
      token_type: 'Bearer',
      expires_in: ACCESS_SECONDS,
      refresh_token: await issue(connection.id, 'refresh', REFRESH_DAYS * 86400),
    },
  }
}

/** Audit and operation name: who, and through which app. */
export const connectionActorName = (user: User, connection: OauthConnection) =>
  `${(user.fullName ?? user.email).slice(0, 60)} via ${connection.clientName}`.slice(0, 120)

/** Who a connection's access token acts as, or null when it no longer works. */
export async function actorFromConnection(value: string, ip: string): Promise<Actor | null> {
  const token = await find('access', value)
  if (!token || token.expiresAt <= now()) return null
  const connection = await OauthConnection.find(token.connectionId)
  const user = await activeOwner(connection)
  if (!connection || !user) return null
  const role = levelRole(connection.level, user.role)
  if (!role) return null
  if (!connection.lastUsedAt || now().diff(connection.lastUsedAt).as('seconds') > 60) {
    connection.lastUsedAt = now()
    await connection.save()
  }
  return {
    id: user.id,
    kind: 'human',
    name: connectionActorName(user, connection),
    role,
    via: 'mcp',
    ip,
    scopes: levelScopes(connection.level, user.role),
    connectionId: connection.id,
  }
}
