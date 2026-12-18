import dns from 'node:dns'
import http from 'node:http'
import https from 'node:https'
import net from 'node:net'
import env from '#start/env'

/**
 * Outbound HTTP for uptime checks and alert webhooks (M11). The panel makes
 * these requests on a user's behalf, so by default they may only reach
 * public addresses: every address the name resolves to is checked at
 * connect time (no DNS rebinding window), redirects are not followed, no
 * proxy is used and the response body is capped.
 */

const blocked = new net.BlockList()
for (const [addr, bits] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['224.0.0.0', 3],
] as const) {
  blocked.addSubnet(addr, bits, 'ipv4')
}
for (const [addr, bits] of [
  ['::', 127],
  ['fc00::', 7],
  ['fe80::', 10],
  ['ff00::', 8],
] as const) {
  blocked.addSubnet(addr, bits, 'ipv6')
}

export function isPrivateAddress(ip: string) {
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip)
  if (mapped) return blocked.check(mapped[1], 'ipv4')
  const family = net.isIP(ip)
  if (!family) return true
  return blocked.check(ip, family === 4 ? 'ipv4' : 'ipv6')
}

const allowPrivate = () => env.get('MONITOR_ALLOW_PRIVATE') === true

/** An http(s) URL without credentials, or null. */
export function normalizeHttpUrl(value: string, opts: { httpsOnly?: boolean } = {}) {
  let url: URL
  try {
    url = new URL(value)
  } catch {
    return null
  }
  const schemes = opts.httpsOnly ? ['https:'] : ['http:', 'https:']
  if (!schemes.includes(url.protocol) || url.username || url.password || !url.hostname) return null
  url.hash = ''
  return url.toString()
}

type LookupCallback = (
  err: NodeJS.ErrnoException | null,
  address: string | dns.LookupAddress[],
  family?: number
) => void

/** dns.lookup that refuses names resolving to private addresses. */
function guardedLookup(hostname: string, options: dns.LookupOptions, callback: LookupCallback) {
  dns.lookup(hostname, { ...options, all: true }, (err, addresses) => {
    if (err) return callback(err, [])
    if (!allowPrivate() && addresses.some((a) => isPrivateAddress(a.address))) {
      const e: NodeJS.ErrnoException = new Error(`${hostname} resolves to a private address`)
      e.code = 'EPRIVATE'
      return callback(e, [])
    }
    if (options.all) return callback(null, addresses)
    callback(null, addresses[0].address, addresses[0].family)
  })
}

export type SafeResponse = {
  status: number
  body: string
  latencyMs: number
  headers: http.IncomingHttpHeaders
  /** The body hit `maxBytes` and was cut short. */
  truncated: boolean
}

export function safeRequest(
  target: string,
  opts: {
    method?: 'GET' | 'POST' | 'DELETE'
    headers?: Record<string, string>
    body?: string
    timeoutMs?: number
    maxBytes?: number
    /**
     * Allow private and loopback addresses for this request. Only for URLs an
     * admin configured on purpose, such as a self-hosted sign-in provider.
     */
    privateOk?: boolean
  } = {}
): Promise<SafeResponse> {
  const url = new URL(target)
  const host = url.hostname.replace(/^\[|\]$/g, '')
  if (net.isIP(host) && !allowPrivate() && !opts.privateOk && isPrivateAddress(host)) {
    return Promise.reject(new Error(`${host} is a private address`))
  }
  const lib = url.protocol === 'https:' ? https : http
  const maxBytes = opts.maxBytes ?? 64 * 1024
  const started = performance.now()
  return new Promise((resolve, reject) => {
    const req = lib.request(
      url,
      {
        method: opts.method ?? 'GET',
        headers: { 'User-Agent': 'RootAdmin-Monitor/1', ...opts.headers },
        timeout: opts.timeoutMs ?? 10_000,
        lookup: opts.privateOk ? undefined : (guardedLookup as never),
        agent: false,
      },
      (res) => {
        const chunks: Buffer[] = []
        let size = 0
        res.on('data', (c: Buffer) => {
          if (size < maxBytes) chunks.push(c.subarray(0, maxBytes - size))
          size += c.length
          if (size >= maxBytes) res.destroy()
        })
        const done = () =>
          resolve({
            status: res.statusCode ?? 0,
            body: Buffer.concat(chunks).toString('utf8'),
            latencyMs: Math.round(performance.now() - started),
            headers: res.headers,
            truncated: size >= maxBytes,
          })
        res.on('end', done)
        res.on('close', done)
        res.on('error', done)
      }
    )
    req.on('timeout', () =>
      req.destroy(new Error(`timed out after ${opts.timeoutMs ?? 10_000} ms`))
    )
    req.on('error', reject)
    if (opts.body) req.write(opts.body)
    req.end()
  })
}

/**
 * One address for a host name, refused when any of its addresses is private
 * (unless MONITOR_ALLOW_PRIVATE or privateOk). For protocols other than
 * HTTP: connect to the returned address, never to the name again.
 */
export async function publicAddress(host: string, privateOk = false) {
  if (net.isIP(host)) {
    if (!privateOk && !allowPrivate() && isPrivateAddress(host)) {
      throw new Error(`${host} is a private address`)
    }
    return host
  }
  const addresses = await dns.promises.lookup(host, { all: true })
  if (!addresses.length) throw new Error(`${host} has no address`)
  if (!privateOk && !allowPrivate() && addresses.some((a) => isPrivateAddress(a.address))) {
    throw new Error(`${host} resolves to a private address`)
  }
  return addresses[0].address
}
