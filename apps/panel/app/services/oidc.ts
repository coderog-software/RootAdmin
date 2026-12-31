import {
  type JsonWebKeyInput,
  constants,
  createHash,
  createPublicKey,
  randomBytes,
  verify as verifySignature,
} from 'node:crypto'
import encryption from '@adonisjs/core/services/encryption'
import env from '#start/env'
import { settings } from '#services/settings'
import { safeRequest } from '#services/safe_http'

/**
 * Single sign-on with OpenID Connect (M15 part 5). Authorization code flow
 * with PKCE and a nonce, ID token signatures checked against the provider's
 * keys, no library. Works with Google, Microsoft Entra ID, Okta, Auth0,
 * Keycloak, Authentik, Zitadel, GitLab and other OIDC providers.
 */

export const SSO_ROLES = ['viewer', 'member', 'admin'] as const
export type SsoRole = (typeof SSO_ROLES)[number]

export interface SsoConfig {
  enabled: boolean
  /** Exactly as the provider's discovery document states it. */
  issuer: string
  clientId: string
  /** Encrypted with APP_KEY. */
  clientSecret: string | null
  label: string
  /** Lower-case domains; empty means any. */
  allowedDomains: string[]
  /** Create an account on first sign-in (otherwise people need an invite first). */
  autoCreate: boolean
  defaultRole: SsoRole
  /** Claim with the person's groups, for role mapping. */
  groupsClaim: string
  /** First matching group wins. Owners are never changed. */
  roleMap: { group: string; role: SsoRole }[]
  /** Accept emails the provider does not mark as verified (Microsoft Entra ID). */
  trustEmail: boolean
  /** Only owners may still sign in with a password. */
  enforce: boolean
}

const KEY = 'sso.oidc'
export const DEFAULT_SSO: SsoConfig = {
  enabled: false,
  issuer: '',
  clientId: '',
  clientSecret: null,
  label: 'Single sign-on',
  allowedDomains: [],
  autoCreate: false,
  defaultRole: 'viewer',
  groupsClaim: 'groups',
  roleMap: [],
  trustEmail: false,
  enforce: false,
}

export async function ssoConfig(): Promise<SsoConfig> {
  return { ...DEFAULT_SSO, ...(await settings.get<Partial<SsoConfig>>(KEY, {})) }
}
export const saveSsoConfig = (c: SsoConfig) => settings.set(KEY, c)
export const sealSecret = (s: string) => encryption.encrypt(s)
const openSecret = (c: SsoConfig) =>
  c.clientSecret ? (encryption.decrypt<string>(c.clientSecret) ?? null) : null

/** What the browser may see. */
export function publicSsoConfig(c: SsoConfig) {
  const { clientSecret, ...rest } = c
  return { ...rest, hasSecret: !!clientSecret }
}

/** The callback URL to register at the provider. Answered by landing_middleware. */
export const redirectUri = () => new URL('/login/sso/callback', env.get('APP_URL')).toString()

// ---------------------------------------------------------------- transport

export interface OidcTransport {
  get(url: string): Promise<unknown>
  postForm(
    url: string,
    form: Record<string, string>,
    headers: Record<string, string>
  ): Promise<unknown>
}

/** https only, unless MONITOR_ALLOW_PRIVATE is set (for a provider on a private network). */
export function checkProviderUrl(value: string): string | null {
  let url: URL
  try {
    url = new URL(value)
  } catch {
    return null
  }
  const plainOk = env.get('MONITOR_ALLOW_PRIVATE') === true
  if (url.protocol !== 'https:' && !(plainOk && url.protocol === 'http:')) return null
  if (url.username || url.password || url.hash) return null
  return url.toString()
}

async function parse(res: { status: number; body: string; truncated: boolean }, what: string) {
  if (res.truncated) throw new Error(`The provider's ${what} answer was too large`)
  let body: unknown
  try {
    body = JSON.parse(res.body)
  } catch {
    throw new Error(`The provider's ${what} answer is not JSON (HTTP ${res.status})`)
  }
  if (res.status !== 200) {
    const e = body as { error?: string; error_description?: string }
    throw new Error(
      `The provider refused the ${what} request (HTTP ${res.status}${e.error ? `: ${e.error}` : ''})`
    )
  }
  return body
}

const httpTransport: OidcTransport = {
  async get(url) {
    const res = await safeRequest(url, {
      headers: { Accept: 'application/json' },
      timeoutMs: 10_000,
      maxBytes: 512 * 1024,
      privateOk: true,
    })
    return parse(res, new URL(url).pathname.includes('openid-configuration') ? 'discovery' : 'keys')
  },
  async postForm(url, form, headers) {
    const body = new URLSearchParams(form).toString()
    const res = await safeRequest(url, {
      method: 'POST',
      headers: {
        'Accept': 'application/json',
        'Content-Type': 'application/x-www-form-urlencoded',
        'Content-Length': String(Buffer.byteLength(body)),
        ...headers,
      },
      body,
      timeoutMs: 10_000,
      maxBytes: 256 * 1024,
      privateOk: true,
    })
    return parse(res, 'token')
  },
}

let transport: OidcTransport = httpTransport
/** For tests. */
export function useOidcTransport(t: OidcTransport | null) {
  transport = t ?? httpTransport
  discoveryCache.clear()
  keyCache.clear()
}

// ---------------------------------------------------------------- discovery

export interface Discovery {
  issuer: string
  authorization_endpoint: string
  token_endpoint: string
  jwks_uri: string
  code_challenge_methods_supported?: string[]
}

const discoveryCache = new Map<string, { at: number; d: Discovery }>()
const keyCache = new Map<string, { at: number; keys: JsonWebKey[] }>()
const HOUR = 60 * 60 * 1000

export async function discover(issuer: string, fresh = false): Promise<Discovery> {
  const hit = discoveryCache.get(issuer)
  if (hit && !fresh && Date.now() - hit.at < HOUR) return hit.d
  const base = checkProviderUrl(issuer)
  if (!base) throw new Error('The issuer must be an https URL')
  const url = `${issuer.replace(/\/+$/, '')}/.well-known/openid-configuration`
  const d = (await transport.get(url)) as Partial<Discovery>
  // The document must name the same issuer (OIDC Discovery 4.3).
  if (d.issuer !== issuer && d.issuer !== issuer.replace(/\/+$/, '')) {
    throw new Error(`The provider says its issuer is "${String(d.issuer)}", not "${issuer}"`)
  }
  for (const k of ['authorization_endpoint', 'token_endpoint', 'jwks_uri'] as const) {
    if (typeof d[k] !== 'string' || !checkProviderUrl(d[k])) {
      throw new Error(`The provider's ${k} is missing or not https`)
    }
  }
  discoveryCache.set(issuer, { at: Date.now(), d: d as Discovery })
  return d as Discovery
}

async function keys(jwksUri: string, fresh = false) {
  const hit = keyCache.get(jwksUri)
  if (hit && !fresh && Date.now() - hit.at < HOUR) return hit.keys
  const body = (await transport.get(jwksUri)) as { keys?: JsonWebKey[] }
  const list = Array.isArray(body.keys) ? body.keys.slice(0, 50) : []
  keyCache.set(jwksUri, { at: Date.now(), keys: list })
  return list
}

// ---------------------------------------------------------------- the flow

const b64url = (b: Buffer) => b.toString('base64url')

export interface Pending {
  state: string
  nonce: string
  verifier: string
  at: number
}

/** Where to send the browser, and what to keep in the session until it comes back. */
export async function startSignIn(c: SsoConfig) {
  const d = await discover(c.issuer)
  const pending: Pending = {
    state: b64url(randomBytes(24)),
    nonce: b64url(randomBytes(24)),
    verifier: b64url(randomBytes(48)),
    at: Date.now(),
  }
  const url = new URL(d.authorization_endpoint)
  url.search = new URLSearchParams({
    response_type: 'code',
    client_id: c.clientId,
    redirect_uri: redirectUri(),
    scope: 'openid email profile',
    state: pending.state,
    nonce: pending.nonce,
    code_challenge: b64url(createHash('sha256').update(pending.verifier).digest()),
    code_challenge_method: 'S256',
  }).toString()
  return { url: url.toString(), pending }
}

export type Claims = Record<string, unknown> & { sub: string; iss: string }

/** Exchange the code, then check the ID token. Returns its claims. */
export async function finishSignIn(c: SsoConfig, code: string, pending: Pending): Promise<Claims> {
  const d = await discover(c.issuer)
  const secret = openSecret(c)
  const headers: Record<string, string> = {}
  const form: Record<string, string> = {
    grant_type: 'authorization_code',
    code,
    redirect_uri: redirectUri(),
    code_verifier: pending.verifier,
  }
  if (secret) {
    // client_secret_basic, the default auth method (RFC 6749 2.3.1 form-encodes both parts).
    const id = encodeURIComponent(c.clientId)
    headers.Authorization = `Basic ${Buffer.from(`${id}:${encodeURIComponent(secret)}`).toString('base64')}`
  } else {
    form.client_id = c.clientId
  }
  const tokens = (await transport.postForm(d.token_endpoint, form, headers)) as {
    id_token?: unknown
  }
  if (typeof tokens.id_token !== 'string') throw new Error('The provider sent no ID token')
  return verifyIdToken(c, d, tokens.id_token, pending.nonce)
}

const ALGS: Record<string, { hash: string | null; pss?: number; ec?: boolean }> = {
  RS256: { hash: 'sha256' },
  RS384: { hash: 'sha384' },
  RS512: { hash: 'sha512' },
  PS256: { hash: 'sha256', pss: 32 },
  PS384: { hash: 'sha384', pss: 48 },
  PS512: { hash: 'sha512', pss: 64 },
  ES256: { hash: 'sha256', ec: true },
  ES384: { hash: 'sha384', ec: true },
  ES512: { hash: 'sha512', ec: true },
  EdDSA: { hash: null },
}

type JsonWebKey = JsonWebKeyInput['key'] & { kid?: string; use?: string }

const SKEW_S = 120

export async function verifyIdToken(
  c: SsoConfig,
  d: Discovery,
  token: string,
  nonce: string,
  now = Date.now()
): Promise<Claims> {
  const parts = token.split('.')
  if (parts.length !== 3) throw new Error('The ID token is malformed')
  let header: { alg?: string; kid?: string }
  let claims: Record<string, unknown>
  try {
    header = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8'))
    claims = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'))
  } catch {
    throw new Error('The ID token is malformed')
  }
  // Only asymmetric algorithms: never "none", never HMAC with the client secret.
  const alg = ALGS[header.alg ?? '']
  if (!alg) throw new Error(`The ID token uses an algorithm that is not allowed (${header.alg})`)

  const pick = (list: JsonWebKey[]) =>
    list.find((k) => (header.kid ? k.kid === header.kid : true) && (!k.use || k.use === 'sig'))
  let jwk = pick(await keys(d.jwks_uri))
  if (!jwk) jwk = pick(await keys(d.jwks_uri, true)) // the provider may have rotated its keys
  if (!jwk) throw new Error('The ID token was signed with a key the provider does not list')

  let ok = false
  try {
    const key = createPublicKey({ key: jwk, format: 'jwk' })
    const data = Buffer.from(`${parts[0]}.${parts[1]}`)
    const sig = Buffer.from(parts[2], 'base64url')
    ok = verifySignature(
      alg.hash,
      data,
      alg.pss
        ? { key, padding: constants.RSA_PKCS1_PSS_PADDING, saltLength: alg.pss }
        : alg.ec
          ? { key, dsaEncoding: 'ieee-p1363' }
          : key,
      sig
    )
  } catch {
    ok = false
  }
  if (!ok) throw new Error('The ID token signature is not valid')

  const nowS = Math.floor(now / 1000)
  const aud = claims.aud
  const audiences = Array.isArray(aud) ? aud : [aud]
  if (claims.iss !== d.issuer) throw new Error('The ID token is from another issuer')
  if (!audiences.includes(c.clientId)) throw new Error('The ID token is for another app')
  if (audiences.length > 1 && claims.azp !== c.clientId) {
    throw new Error('The ID token is for another app')
  }
  if (typeof claims.exp !== 'number' || claims.exp < nowS - SKEW_S) {
    throw new Error('The ID token has expired')
  }
  if (typeof claims.iat === 'number' && claims.iat > nowS + SKEW_S) {
    throw new Error('The ID token is from the future; check the server clock')
  }
  if (claims.nonce !== nonce) throw new Error('The ID token does not match this sign-in')
  if (typeof claims.sub !== 'string' || !claims.sub) throw new Error('The ID token has no subject')
  return claims as Claims
}

// ---------------------------------------------------------------- who is it

export interface Identity {
  subject: string
  email: string | null
  emailVerified: boolean
  name: string | null
  groups: string[]
}

export function identityOf(c: SsoConfig, claims: Claims): Identity {
  const email =
    typeof claims.email === 'string'
      ? claims.email
      : typeof claims.preferred_username === 'string' && claims.preferred_username.includes('@')
        ? claims.preferred_username
        : null
  const verified = claims.email_verified === true || claims.email_verified === 'true'
  const raw = c.groupsClaim ? claims[c.groupsClaim] : undefined
  const groups = Array.isArray(raw)
    ? raw.filter((g): g is string => typeof g === 'string').slice(0, 200)
    : typeof raw === 'string'
      ? [raw]
      : []
  return {
    subject: `${claims.iss}|${claims.sub}`.slice(0, 400),
    email: email ? email.trim().toLowerCase().slice(0, 254) : null,
    emailVerified: verified || (c.trustEmail && !!email),
    name: typeof claims.name === 'string' ? claims.name.slice(0, 100) : null,
    groups,
  }
}

export function domainAllowed(c: SsoConfig, email: string | null) {
  if (!c.allowedDomains.length) return true
  const domain = email?.split('@')[1]
  return !!domain && c.allowedDomains.includes(domain)
}

/** The role the groups map to, if any. */
export function mappedRole(c: SsoConfig, groups: string[]): SsoRole | null {
  for (const m of c.roleMap) if (groups.includes(m.group)) return m.role
  return null
}
