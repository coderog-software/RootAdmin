import { generateKeyPairSync, X509Certificate } from 'node:crypto'
import { request as httpsRequest, type Server as HttpsServer } from 'node:https'
import type { TLSSocket } from 'node:tls'
import { test } from '@japa/runner'
import app from '@adonisjs/core/services/app'
import testUtils from '@adonisjs/core/services/test_utils'
import limiter from '@adonisjs/limiter/services/main'
import env from '#start/env'
import User from '#models/user'
import Server from '#models/server'
import engine from '#services/operation_engine'
import { actorFromUser } from '#services/actor'
import { settings } from '#services/settings'
import {
  REQUIRED_KEY,
  forgetIdentity,
  panelIdentity,
  parseClientCert,
  startAgentListener,
} from '#services/agent_tls'
import { selfSignedCert, spkiPin } from '#services/x509'
import '#app/operations/index'

const PORT = 9443
const base = () => `http://${env.get('HOST')}:${env.get('PORT')}`

/** A fresh agent identity: key pair and self-signed certificate. */
function identity(days = 90) {
  const kp = generateKeyPairSync('ec', { namedCurve: 'P-256' })
  const cert = selfSignedCert({ ...kp, commonName: 'rootadmin-agent test', days })
  return {
    cert,
    key: kp.privateKey.export({ type: 'pkcs8', format: 'pem' }) as string,
    pin: spkiPin(new X509Certificate(cert)),
  }
}

const plain = (path: string, token: string | null, body?: unknown) =>
  fetch(`${base()}/agent/v1${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: {
      'Accept': 'application/json',
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  })

/** A request over the mutual TLS listener. Returns status, body and the panel's key pin. */
function mutual(
  path: string,
  token: string,
  who: { cert: string; key: string } | null,
  body: unknown = {}
) {
  return new Promise<{ status: number; body: any; serverPin: string }>((resolve, reject) => {
    const raw = JSON.stringify(body)
    const req = httpsRequest(
      {
        host: '127.0.0.1',
        port: PORT,
        path,
        method: 'POST',
        ...(who ? { cert: who.cert, key: who.key } : {}),
        // Self-signed: the test checks the pin below, as the agent does.
        rejectUnauthorized: false,
        headers: {
          'Accept': 'application/json',
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(raw),
          'Authorization': `Bearer ${token}`,
        },
      },
      (res) => {
        const peer = (res.socket as TLSSocket).getPeerCertificate()
        let text = ''
        res.on('data', (c) => (text += c))
        res.on('end', () =>
          resolve({
            status: res.statusCode ?? 0,
            body: text ? JSON.parse(text) : null,
            serverPin: spkiPin(new X509Certificate(peer.raw)),
          })
        )
      }
    )
    req.on('error', reject)
    req.end(raw)
  })
}

const status = async (p: Promise<{ status: number }>) => {
  const r = await p
  return r.status
}

async function newServer() {
  const server = new Server()
  server.name = 'web-1'
  const code = server.issueEnrollCode()
  await server.save()
  return code
}

async function enroll(clientCert?: string) {
  const res = await plain('/enroll', null, {
    code: await newServer(),
    facts: { hostname: 'web-1.local' },
    ...(clientCert ? { clientCert } : {}),
  })
  return { status: res.status, ...((await res.json()) as any) }
}

test.group('Agent mutual TLS', (group) => {
  let listener: HttpsServer
  group.setup(async () => {
    env.set('AGENT_MTLS_PORT', String(PORT))
    env.set('AGENT_MTLS_URL', `https://127.0.0.1:${PORT}`)
    forgetIdentity()
    const server = await app.container.make('server')
    listener = await startAgentListener((req, res) => server.handle(req, res), PORT, '127.0.0.1')
    return async () => {
      listener.closeAllConnections()
      await new Promise((r) => listener.close(r))
      env.set('AGENT_MTLS_PORT', '')
      env.set('AGENT_MTLS_URL', '')
      forgetIdentity()
    }
  })
  group.each.setup(() => testUtils.db().withGlobalTransaction())
  group.each.teardown(async () => {
    settings.clearCache()
    forgetIdentity()
    await limiter.clear() // enrolment is rate limited per address
  })

  test('enrolling with a certificate pins both sides', async ({ assert }) => {
    const me = identity()
    const res = await enroll(me.cert)
    assert.equal(res.status, 200)
    const panel = await panelIdentity()
    assert.deepEqual(res.mtls, { url: `https://127.0.0.1:${PORT}`, pin: panel.pin })
    const server = await Server.findOrFail(res.serverId)
    assert.equal(server.agentCertPin, me.pin)

    // The pinned agent works over mutual TLS, and the panel shows the pinned key.
    const hb = await mutual('/agent/v1/heartbeat', res.token, me)
    assert.equal(hb.status, 200)
    assert.equal(hb.serverPin, panel.pin)

    // The same credential is refused without the certificate, or with another one.
    assert.equal(await status(plain('/heartbeat', res.token, {})), 403)
    assert.equal(await status(mutual('/agent/v1/heartbeat', res.token, identity())), 403)
    // The listener serves nothing without a certificate, and nothing but the agent API.
    assert.equal(await status(mutual('/agent/v1/heartbeat', res.token, null)), 404)
    assert.equal(await status(mutual('/login', res.token, me)), 404)
    assert.equal(await status(mutual('/agent/v1/enroll', res.token, me)), 404)
  })

  test('token-only agents are offered mutual TLS and can switch and renew', async ({ assert }) => {
    const res = await enroll()
    assert.notProperty(res, 'mtls')
    const hb = await plain('/heartbeat', res.token, {})
    const offer = ((await hb.json()) as any).mtls
    assert.equal(offer.url, `https://127.0.0.1:${PORT}`)

    const first = identity()
    const pinned = await plain('/mtls', res.token, { clientCert: first.cert })
    assert.equal(pinned.status, 200)
    assert.equal(await status(plain('/heartbeat', res.token, {})), 403)
    // Once pinned, a new certificate can only come over mutual TLS with the current one.
    assert.equal(await status(plain('/mtls', res.token, { clientCert: identity().cert })), 403)

    const next = identity()
    const renew = await mutual('/agent/v1/mtls', res.token, first, { clientCert: next.cert })
    assert.equal(renew.status, 200)
    assert.equal(await status(mutual('/agent/v1/heartbeat', res.token, first)), 403)
    assert.equal(await status(mutual('/agent/v1/heartbeat', res.token, next)), 200)
  })

  test('requiring it refuses token-only agents except to register', async ({ assert }) => {
    const owner = await User.create({
      email: 'o@example.com',
      password: 'x'.repeat(16),
      role: 'owner',
      kind: 'human',
    })
    const { operation } = await engine.request(
      'security.agent_mtls.set',
      { required: true },
      actorFromUser(owner, 'ui')
    )
    await engine.drain()
    await operation.refresh()
    assert.equal(operation.status, 'succeeded')

    const res = await enroll()
    assert.equal(await status(plain('/heartbeat', res.token, {})), 403)
    const me = identity()
    assert.equal(await status(plain('/mtls', res.token, { clientCert: me.cert })), 200)
    assert.equal(await status(mutual('/agent/v1/heartbeat', res.token, me)), 200)
  })

  test('only sensible client certificates are pinned', ({ assert }) => {
    assert.throws(() => parseClientCert('not a cert'), /not a valid PEM/)
    assert.throws(() => parseClientCert(identity(3650).cert), /at most 400 days/)
    const old = generateKeyPairSync('ec', { namedCurve: 'P-256' })
    const expired = selfSignedCert({
      ...old,
      commonName: 'old',
      days: 30,
      now: new Date(Date.now() - 60 * 86_400_000),
    })
    assert.throws(() => parseClientCert(expired), /not valid now/)
    const p384 = generateKeyPairSync('ec', { namedCurve: 'P-384' })
    assert.throws(
      () => parseClientCert(selfSignedCert({ ...p384, commonName: 'x', days: 30 })),
      /P-256 or Ed25519/
    )
    assert.equal(parseClientCert(identity().cert).pin.length, 64)
  })

  test('the panel key is made once and kept', async ({ assert }) => {
    const a = await panelIdentity()
    forgetIdentity()
    const b = await panelIdentity()
    assert.equal(a.pin, b.pin)
    const stored = await settings.get<{ key: string } | null>('agent_tls.identity', null)
    assert.notInclude(stored!.key, 'PRIVATE KEY')
  })
})

test.group('Agent mutual TLS, listener off', (group) => {
  group.each.setup(() => testUtils.db().withGlobalTransaction())
  group.each.teardown(async () => {
    settings.clearCache()
    await limiter.clear()
  })

  test('enrolment ignores certificates and it cannot be required', async ({ assert }) => {
    const res = await enroll(identity().cert)
    assert.equal(res.status, 200)
    assert.notProperty(res, 'mtls')
    const unpinned = await Server.findOrFail(res.serverId)
    assert.isNull(unpinned.agentCertPin)

    const owner = await User.create({
      email: 'o2@example.com',
      password: 'x'.repeat(16),
      role: 'owner',
      kind: 'human',
    })
    const { operation } = await engine.request(
      'security.agent_mtls.set',
      { required: true },
      actorFromUser(owner, 'ui')
    )
    await engine.drain()
    await operation.refresh()
    assert.equal(operation.status, 'failed')
    assert.isFalse(await settings.get(REQUIRED_KEY, false))
  })

  test('a leftover "required" setting never locks agents out while the listener is off', async ({
    assert,
  }) => {
    await settings.set(REQUIRED_KEY, true)
    const res = await enroll()
    assert.equal(await status(plain('/heartbeat', res.token, {})), 200)
  })
})
