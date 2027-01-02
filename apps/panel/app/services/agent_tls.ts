/**
 * Mutual TLS for server agents (M15 part 6, ADR 0025).
 *
 * A second listener, only for /agent/v1, that asks every client for a
 * certificate. There is no certificate authority: the panel and each agent make
 * their own self-signed ECDSA P-256 certificates and pin each other's public key.
 * The agent learns the panel's pin when it enrolls (over the normal HTTPS
 * address); the panel learns the agent's pin from the same request, or later
 * through the agent's bearer credential.
 */
import { X509Certificate, createPrivateKey, generateKeyPairSync } from 'node:crypto'
import { createServer, type Server as HttpsServer } from 'node:https'
import type { Socket } from 'node:net'
import type { TLSSocket } from 'node:tls'
import type { IncomingMessage, ServerResponse } from 'node:http'
import encryption from '@adonisjs/core/services/encryption'
import env from '#start/env'
import { settings } from '#services/settings'
import { selfSignedCert, spkiPin } from '#services/x509'

const IDENTITY_KEY = 'agent_tls.identity'
export const REQUIRED_KEY = 'security.agent_mtls_required'
const PANEL_CERT_DAYS = 3650
/** Agents renew well before this, and the panel refuses longer-lived certificates. */
export const MAX_CLIENT_CERT_DAYS = 400

interface Identity {
  cert: string
  /** PKCS#8 PEM, encrypted with the app key. */
  key: string
}

/** Where agents dial for mutual TLS, or null when the listener is off. */
export function mtlsUrl(): string | null {
  return mtlsUrls()[0] ?? null
}

/**
 * Every panel's mutual TLS address. AGENT_MTLS_URL may list several, comma
 * separated, when panels on several servers share one database (M16); agents
 * try them in order.
 */
export function mtlsUrls(): string[] {
  const port = env.get('AGENT_MTLS_PORT')
  if (!port) return []
  const explicit = env.get('AGENT_MTLS_URL')
  if (explicit) {
    return explicit
      .split(',')
      .map((u) => u.trim().replace(/\/+$/, ''))
      .filter((u) => u.startsWith('https://'))
      .slice(0, 10)
  }
  const app = new URL(env.get('APP_URL'))
  return [`https://${app.hostname}:${port}`]
}

let cached: { cert: string; keyPem: string; pin: string } | null = null

/** The listener's certificate and key, made on first use and kept in settings. */
export async function panelIdentity() {
  if (cached) return cached
  let id = await settings.get<Identity | null>(IDENTITY_KEY, null)
  if (!id) {
    const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
    const cert = selfSignedCert({
      privateKey,
      publicKey,
      commonName: 'RootAdmin agent endpoint',
      days: PANEL_CERT_DAYS,
    })
    const pem = privateKey.export({ type: 'pkcs8', format: 'pem' }) as string
    id = await settings.add<Identity>(IDENTITY_KEY, { cert, key: encryption.encrypt(pem) })
  }
  const pem = encryption.decrypt<string>(id.key)
  if (!pem) throw new Error('The agent TLS key cannot be read with this APP_KEY')
  createPrivateKey(pem) // fails early on a damaged key
  cached = { cert: id.cert, keyPem: pem, pin: spkiPin(new X509Certificate(id.cert)) }
  return cached
}

/** What an agent needs to switch to mutual TLS, or null when it is off. */
export async function mtlsOffer() {
  const url = mtlsUrl()
  if (!url) return null
  const id = await panelIdentity()
  const urls = mtlsUrls()
  return { url, pin: id.pin, ...(urls.length > 1 ? { urls } : {}) }
}

/**
 * Whether token-only agents are refused. Never while the listener is off:
 * agents could not register, so every server would be locked out.
 */
export async function mtlsRequired() {
  if (!mtlsUrl()) return false
  return settings.get<boolean>(REQUIRED_KEY, false)
}

/** For tests. */
export function forgetIdentity() {
  cached = null
}

export interface ClientCert {
  pin: string
  expiresAt: Date
}

/**
 * Checks a certificate an agent offers to be pinned: ECDSA P-256 or Ed25519,
 * valid now, and not valid for longer than MAX_CLIENT_CERT_DAYS.
 */
export function parseClientCert(pem: string, now = new Date()): ClientCert {
  let cert: X509Certificate
  try {
    cert = new X509Certificate(pem)
  } catch {
    throw new Error('The client certificate is not a valid PEM certificate')
  }
  const key = cert.publicKey
  const okKey =
    key.asymmetricKeyType === 'ed25519' ||
    (key.asymmetricKeyType === 'ec' && key.asymmetricKeyDetails?.namedCurve === 'prime256v1')
  if (!okKey) throw new Error('The client certificate must use an ECDSA P-256 or Ed25519 key')
  if (!cert.verify(key)) throw new Error('The client certificate must be self-signed')
  const from = cert.validFromDate
  const to = cert.validToDate
  if (from.getTime() > now.getTime() + 5 * 60_000 || to.getTime() <= now.getTime()) {
    throw new Error('The client certificate is not valid now')
  }
  if (to.getTime() - from.getTime() > (MAX_CLIENT_CERT_DAYS + 1) * 86_400_000) {
    throw new Error(`The client certificate may be valid for at most ${MAX_CLIENT_CERT_DAYS} days`)
  }
  return { pin: spkiPin(cert), expiresAt: to }
}

/**
 * The certificate the client presented on this connection, if it came in on
 * the mutual TLS listener and is valid now. Never trusts a header.
 */
export function peerCert(socket: Socket): ClientCert | null {
  const tls = socket as TLSSocket
  if (!tls.encrypted || !listening.has(tls.server as unknown as HttpsServer)) return null
  const raw = tls.getPeerCertificate?.()?.raw
  if (!raw) return null
  try {
    const cert = new X509Certificate(raw)
    const now = Date.now()
    if (cert.validFromDate.getTime() > now + 5 * 60_000 || cert.validToDate.getTime() <= now) {
      return null
    }
    return { pin: spkiPin(cert), expiresAt: cert.validToDate }
  } catch {
    return null
  }
}

const listening = new Set<HttpsServer>()

/**
 * Starts the agent listener. It serves /agent/v1 only, through the same
 * routes and middleware as the main server; anything else gets 404.
 */
export async function startAgentListener(
  handle: (req: IncomingMessage, res: ServerResponse) => void,
  port: number,
  host = '0.0.0.0'
): Promise<HttpsServer> {
  const id = await panelIdentity()
  const srv = createServer(
    {
      cert: id.cert,
      key: id.keyPem,
      minVersion: 'TLSv1.3',
      requestCert: true,
      // Self-signed client certificates: the pin is checked per request instead.
      rejectUnauthorized: false,
    },
    (req, res) => {
      const path = (req.url ?? '').split('?')[0]
      const cert = (req.socket as TLSSocket).getPeerCertificate?.()
      if (!path.startsWith('/agent/v1/') || path === '/agent/v1/enroll' || !cert?.raw) {
        res.writeHead(404, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ error: 'Not found' }))
        return
      }
      handle(req, res)
    }
  )
  srv.headersTimeout = 30_000
  srv.requestTimeout = 60_000
  await new Promise<void>((resolve, reject) => {
    srv.once('error', reject)
    srv.listen(port, host, () => resolve())
  })
  listening.add(srv)
  srv.once('close', () => listening.delete(srv))
  return srv
}
