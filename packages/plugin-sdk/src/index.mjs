// @ts-check
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { chmodSync, existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import http from 'node:http'

/**
 * RootAdmin plugin SDK (M18). A plugin is a small HTTP service that the
 * panel calls with signed requests. It serves:
 *
 *   GET  /rootadmin-plugin.json   its manifest (no secrets in it)
 *   POST /connect                 one-time pairing, with the setup code
 *   POST /operations/:name        run one of its operations (signed)
 *   POST /events                  an event it subscribed to (signed)
 *
 * It acts on RootAdmin only through the token it gets when paired, whose
 * scopes the admin saw in the manifest. Zero dependencies.
 */

export const PROTOCOL = 1
const ID = /^[a-z][a-z0-9_]{1,30}$/
const OP = /^[a-z][a-z0-9_]{0,40}$/
const MAX_BODY = 1024 * 1024
const WINDOW_S = 300

/**
 * @typedef {{ name: string, label: string, type: 'text'|'boolean'|'select'|'server'|'json',
 *   options?: string[], help?: string, optional?: boolean, sensitive?: boolean }} Field
 * @typedef {{ kind: string, name: string|null, role: string, via: string }} Actor
 * @typedef {{ operationId: string, actor: Actor, api: Api }} OperationContext
 * @typedef {{ title: string, description?: string, risk?: 'low'|'medium'|'high',
 *   minRole?: 'member'|'admin', fields?: Field[], timeoutSeconds?: number,
 *   run: (input: Record<string, any>, ctx: OperationContext) => Promise<unknown> | unknown }} OperationSpec
 * @typedef {{ event: string, subject: string, state: string, message: string, at: string }} PluginEvent
 * @typedef {{ id: string, name: string, version: string, description?: string,
 *   scopes?: string[], operations?: Record<string, OperationSpec>,
 *   events?: Record<string, (event: PluginEvent, ctx: { api: Api }) => Promise<void> | void>,
 *   stateFile?: string, setupCode?: string, log?: (line: string) => void }} PluginSpec
 * @typedef {{ pluginId: string, secret: string, token: string, panelUrl: string }} Pairing
 */

/**
 * Signs a request the way the panel does:
 * `t=<unix>,v1=<hex HMAC-SHA256 of "t.path.body">`, so a body can't be replayed to another path.
 * @param {string} secret @param {string} path @param {string} body
 */
export function sign(secret, path, body, now = Math.floor(Date.now() / 1000)) {
  const mac = createHmac('sha256', secret).update(`${now}.${path}.${body}`).digest('hex')
  return `t=${now},v1=${mac}`
}

/**
 * Checks a signature header. Answers an error string, or null when good.
 * @param {string} secret @param {string} path @param {string} body @param {string|undefined} header
 */
export function verify(secret, path, body, header, now = Math.floor(Date.now() / 1000)) {
  const m = /^t=(\d{1,12}),v1=([0-9a-f]{64})$/.exec(header ?? '')
  if (!m) return 'missing or malformed signature'
  const t = Number(m[1])
  if (Math.abs(now - t) > WINDOW_S) return 'signature too old'
  const want = createHmac('sha256', secret).update(`${t}.${path}.${body}`).digest()
  const got = Buffer.from(m[2], 'hex')
  return got.length === want.length && timingSafeEqual(got, want) ? null : 'bad signature'
}

/** The plugin's calls back to RootAdmin, with its own scoped token. */
export class Api {
  /** @param {() => Pairing | null} pairing @param {typeof fetch} [f] */
  constructor(pairing, f = globalThis.fetch) {
    this.pairing = pairing
    this.fetch = f
  }

  /** @param {string} method @param {string} path @param {unknown} [body] */
  async request(method, path, body) {
    const p = this.pairing()
    if (!p) throw new Error('This plugin is not connected to RootAdmin yet')
    const res = await this.fetch(`${p.panelUrl.replace(/\/+$/, '')}/api/v1${path}`, {
      method,
      headers: {
        'Authorization': `Bearer ${p.token}`,
        'Accept': 'application/json',
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    const data = await res.json().catch(() => ({}))
    if (!res.ok) throw new Error(data.error ?? data.message ?? `RootAdmin answered ${res.status}`)
    return data
  }

  /** Requests an operation and waits up to `wait` seconds for it. */
  run(name, input = {}, wait = 30) {
    return this.request('POST', `/operations?wait=${wait}`, { name, input })
  }
}

/** Builds the manifest the panel reads. Throws on a spec the panel would refuse. */
export function manifestOf(/** @type {PluginSpec} */ spec) {
  if (!ID.test(spec.id)) throw new Error('Plugin id: 2-31 of a-z, 0-9 and _, starting with a letter')
  const operations = Object.entries(spec.operations ?? {}).map(([name, op]) => {
    if (!OP.test(name)) throw new Error(`Operation name "${name}": a-z, 0-9 and _`)
    return {
      name,
      title: op.title,
      description: op.description ?? '',
      risk: op.risk ?? 'medium',
      minRole: op.minRole ?? 'member',
      fields: op.fields ?? [],
      timeoutSeconds: op.timeoutSeconds ?? 60,
    }
  })
  return {
    protocol: PROTOCOL,
    id: spec.id,
    name: spec.name,
    version: spec.version,
    description: spec.description ?? '',
    scopes: spec.scopes ?? [],
    operations,
    events: Object.keys(spec.events ?? {}),
  }
}

function setupCode() {
  const raw = randomBytes(9).toString('base64url').toUpperCase().replace(/[^A-Z0-9]/g, 'X')
  return `${raw.slice(0, 4)}-${raw.slice(4, 8)}-${raw.slice(8, 12)}`
}

/**
 * Creates the plugin. `handler` is a node:http request listener; `listen`
 * starts a server. Pairing is kept in `stateFile` (mode 0600).
 * @param {PluginSpec} spec
 */
export function createPlugin(spec) {
  const manifest = manifestOf(spec)
  const log = spec.log ?? ((line) => console.log(line))
  const stateFile = spec.stateFile ?? 'rootadmin-plugin.state.json'
  /** @type {Pairing | null} */
  let pairing = existsSync(stateFile) ? JSON.parse(readFileSync(stateFile, 'utf8')) : null
  const code = spec.setupCode ?? setupCode()
  if (!pairing) log(`RootAdmin setup code for plugin "${spec.id}": ${code}`)
  const api = new Api(() => pairing)
  /** Delivery ids seen in the signature window, against replays. */
  const seen = new Map()

  function remember(id) {
    const now = Date.now()
    for (const [k, at] of seen) if (now - at > WINDOW_S * 2000) seen.delete(k)
    if (seen.has(id)) return false
    seen.set(id, now)
    return true
  }

  /** @param {http.IncomingMessage} req */
  function readBody(req) {
    return new Promise((resolve, reject) => {
      const chunks = []
      let size = 0
      req.on('data', (c) => {
        size += c.length
        if (size > MAX_BODY) {
          reject(new Error('too large'))
          req.destroy()
          return
        }
        chunks.push(c)
      })
      req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
      req.on('error', reject)
    })
  }

  /** @param {http.ServerResponse} res @param {number} status @param {unknown} body */
  function send(res, status, body) {
    const text = JSON.stringify(body)
    res.writeHead(status, {
      'Content-Type': 'application/json',
      'Content-Length': Buffer.byteLength(text),
      'Cache-Control': 'no-store',
    })
    res.end(text)
  }

  /** Signed requests only, from the panel this plugin is paired with, each delivered once. */
  function checkSigned(req, path, body) {
    if (!pairing) return 'not connected'
    if (req.headers['x-rootadmin-plugin'] !== pairing.pluginId) return 'wrong plugin'
    const bad = verify(pairing.secret, path, body, /** @type {string} */ (req.headers['x-rootadmin-signature']))
    if (bad) return bad
    const delivery = String(req.headers['x-rootadmin-delivery'] ?? '')
    if (!/^[0-9a-f-]{36}$/.test(delivery) || !remember(delivery)) return 'replayed or missing delivery id'
    return null
  }

  /** @type {http.RequestListener} */
  async function handler(req, res) {
    try {
      const path = new URL(req.url ?? '/', 'http://plugin').pathname
      if (req.method === 'GET' && path === '/rootadmin-plugin.json') return send(res, 200, manifest)
      if (req.method !== 'POST') return send(res, 404, { error: 'not found' })
      const body = await readBody(req)

      if (path === '/connect') {
        if (pairing) return send(res, 409, { error: 'already connected; delete the state file to pair again' })
        let data
        try {
          data = JSON.parse(body)
        } catch {
          return send(res, 400, { error: 'bad JSON' })
        }
        const given = Buffer.from(String(data.setupCode ?? ''))
        const want = Buffer.from(code)
        if (given.length !== want.length || !timingSafeEqual(given, want)) {
          return send(res, 403, { error: 'wrong setup code' })
        }
        if (!/^[0-9a-f-]{36}$/.test(data.pluginId) || typeof data.secret !== 'string' || data.secret.length < 32 ||
          typeof data.token !== 'string' || !/^https?:\/\//.test(String(data.panelUrl))) {
          return send(res, 400, { error: 'incomplete pairing' })
        }
        const next = { pluginId: data.pluginId, secret: data.secret, token: data.token, panelUrl: data.panelUrl }
        writeFileSync(`${stateFile}.tmp`, JSON.stringify(next), { mode: 0o600 })
        chmodSync(`${stateFile}.tmp`, 0o600)
        renameSync(`${stateFile}.tmp`, stateFile)
        pairing = next
        log(`Plugin "${spec.id}" connected to ${next.panelUrl}`)
        return send(res, 200, { connected: true, id: spec.id, version: spec.version })
      }

      const denied = checkSigned(req, path, body)
      if (denied) return send(res, 401, { error: denied })
      const data = JSON.parse(body)

      const op = /^\/operations\/([a-z][a-z0-9_]{0,40})$/.exec(path)
      if (op) {
        const def = spec.operations?.[op[1]]
        if (!def) return send(res, 404, { error: 'no such operation' })
        try {
          const result = await def.run(data.input ?? {}, { operationId: data.operation?.id, actor: data.actor, api })
          return send(res, 200, { result: result ?? null })
        } catch (error) {
          return send(res, 422, { error: String(/** @type {Error} */ (error)?.message ?? error).slice(0, 1000) })
        }
      }
      if (path === '/events') {
        const fn = spec.events?.[data.event]
        if (fn) await fn(data, { api })
        return send(res, 200, { received: true })
      }
      return send(res, 404, { error: 'not found' })
    } catch (error) {
      if (!res.headersSent) send(res, 400, { error: 'bad request' })
    }
  }

  return {
    manifest,
    handler,
    api,
    get connected() {
      return pairing !== null
    },
    /** @param {number} port @param {string} [host] */
    listen(port, host = '127.0.0.1') {
      const server = http.createServer(handler)
      return new Promise((resolve) => server.listen(port, host, () => resolve(server)))
    },
  }
}
