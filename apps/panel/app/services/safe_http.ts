import { createHash } from 'node:crypto'
import dns from 'node:dns'
import http from 'node:http'
import https from 'node:https'
import net from 'node:net'
import type { Writable } from 'node:stream'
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
    method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'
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

/**
 * Downloads an https URL into `out` with the same address guard as
 * safeRequest: https only, no credentials in the URL, a size cap, an idle
 * timeout, and at most `maxRedirects` redirects, each one checked again
 * (still https, still a public address). No cookies or auth are sent.
 * Errors never repeat the URL, which may carry a signed token.
 */
export async function safeDownload(
  target: string,
  out: Writable,
  opts: {
    maxBytes: number
    maxRedirects?: number
    idleMs?: number
    ca?: string
    privateOk?: boolean
  }
): Promise<{ size: number; sha256: string; finalUrl: string }> {
  let url = new URL(target)
  for (let hop = 0; ; hop++) {
    if (url.protocol !== 'https:' || url.username || url.password) {
      throw new Error('Only https links without a user name or password can be used')
    }
    const host = url.hostname.replace(/^\[|\]$/g, '')
    if (net.isIP(host) && !allowPrivate() && !opts.privateOk && isPrivateAddress(host)) {
      throw new Error('The link points at a private address')
    }
    const res = await new Promise<http.IncomingMessage>((resolve, reject) => {
      const req = https.request(url, {
        method: 'GET',
        headers: { 'User-Agent': 'RootAdmin-Import/1', 'Accept': '*/*' },
        timeout: opts.idleMs ?? 60_000,
        lookup: opts.privateOk ? undefined : (guardedLookup as never),
        agent: false,
        ...(opts.ca ? { ca: opts.ca } : {}),
      })
      req.on('response', resolve)
      req.on('timeout', () => req.destroy(new Error('The link stopped answering')))
      req.on('error', (e: NodeJS.ErrnoException) =>
        reject(
          e.code === 'EPRIVATE'
            ? new Error('The link points at a private address')
            : new Error(`Could not download the link: ${e.code ?? e.message}`)
        )
      )
      req.end()
    })
    const status = res.statusCode ?? 0
    if (status >= 300 && status < 400 && res.headers.location) {
      res.resume()
      if (hop >= (opts.maxRedirects ?? 3)) throw new Error('The link redirects too many times')
      url = new URL(res.headers.location, url)
      continue
    }
    if (status !== 200) {
      res.resume()
      throw new Error(`The link answered ${status}`)
    }
    const declared = Number(res.headers['content-length'] ?? 0)
    if (declared > opts.maxBytes) {
      res.destroy()
      throw new Error('The backup is larger than the import limit')
    }
    const hash = createHash('sha256')
    let size = 0
    await new Promise<void>((resolve, reject) => {
      res.on('data', (chunk: Buffer) => {
        size += chunk.length
        if (size > opts.maxBytes) {
          res.destroy(new Error('The backup is larger than the import limit'))
          return
        }
        hash.update(chunk)
        if (!out.write(chunk)) {
          res.pause()
          out.once('drain', () => res.resume())
        }
      })
      res.once('error', reject)
      res.once('aborted', () => reject(new Error('The download stopped early')))
      res.once('end', resolve)
    })
    if (declared && size !== declared) throw new Error('The download stopped early')
    await new Promise<void>((resolve, reject) =>
      out.end((err?: Error | null) => (err ? reject(err) : resolve()))
    )
    if (!size) throw new Error('The link gave an empty file')
    return { size, sha256: hash.digest('hex'), finalUrl: url.toString() }
  }
}
