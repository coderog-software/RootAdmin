import { createHash, createHmac } from 'node:crypto'
import { createReadStream } from 'node:fs'
import http from 'node:http'
import https from 'node:https'
import type { Readable } from 'node:stream'

/**
 * A minimal S3 client (Signature Version 4, path-style URLs) for the panel's
 * own backups. It only puts and deletes objects, so no SDK is needed. It
 * never follows redirects and never uses a proxy. The endpoint was checked
 * when the target was saved (https, or http to a private IP).
 */
export type S3Config = {
  endpoint: string
  region: string
  bucket: string
  accessKey: string
  secretKey: string
}

const TIMEOUT_MS = 60_000

const hmac = (key: Buffer | string, data: string) => createHmac('sha256', key).update(data).digest()
const sha256 = (data: Buffer | string) => createHash('sha256').update(data).digest('hex')

/** RFC 3986 encoding as SigV4 wants it. */
function enc(value: string, keepSlash: boolean) {
  const out = encodeURIComponent(value).replace(
    /[!'()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`
  )
  return keepSlash ? out.replaceAll('%2F', '/') : out
}

export class S3Client {
  constructor(
    private cfg: S3Config,
    private now: () => Date = () => new Date()
  ) {}

  #sign(method: string, key: string, payloadHash: string, extra: Record<string, string>) {
    const url = new URL(this.cfg.endpoint)
    const path = `/${enc(this.cfg.bucket, false)}${key ? `/${enc(key, true)}` : ''}`
    const amzDate = this.now()
      .toISOString()
      .replace(/[-:]|\.\d{3}/g, '')
    const day = amzDate.slice(0, 8)
    const headers: Record<string, string> = {
      'host': url.host,
      'x-amz-content-sha256': payloadHash,
      'x-amz-date': amzDate,
      ...extra,
    }
    const names = Object.keys(headers).sort()
    const canonHeaders = names.map((n) => `${n}:${headers[n].trim()}\n`).join('')
    const signed = names.join(';')
    const canon = [method, path, '', canonHeaders, signed, payloadHash].join('\n')
    const scope = `${day}/${this.cfg.region}/s3/aws4_request`
    const toSign = `AWS4-HMAC-SHA256\n${amzDate}\n${scope}\n${sha256(canon)}`
    let k = hmac(`AWS4${this.cfg.secretKey}`, day)
    k = hmac(k, this.cfg.region)
    k = hmac(k, 's3')
    k = hmac(k, 'aws4_request')
    const sig = createHmac('sha256', k).update(toSign).digest('hex')
    headers.authorization = `AWS4-HMAC-SHA256 Credential=${this.cfg.accessKey}/${scope}, SignedHeaders=${signed}, Signature=${sig}`
    delete headers.host
    return { url: new URL(path, url), headers }
  }

  #send(
    method: string,
    key: string,
    payloadHash: string,
    extra: Record<string, string>,
    body?: Readable
  ): Promise<{ status: number; text: string }> {
    const { url, headers } = this.#sign(method, key, payloadHash, extra)
    const lib = url.protocol === 'https:' ? https : http
    return new Promise((resolve, reject) => {
      const req = lib.request(
        url,
        { method, headers, timeout: TIMEOUT_MS, agent: false },
        (res) => {
          let text = ''
          res.setEncoding('utf8')
          res.on('data', (d: string) => {
            if (text.length < 4096) text += d
          })
          res.on('end', () => resolve({ status: res.statusCode ?? 0, text }))
          res.on('error', reject)
        }
      )
      req.on('timeout', () => req.destroy(new Error('S3 did not answer in time')))
      req.on('error', reject)
      if (body) {
        body.on('error', (e) => req.destroy(e))
        body.pipe(req)
      } else {
        req.end()
      }
    })
  }

  static #error(res: { status: number; text: string }) {
    const code = /<Code>([^<]{1,80})<\/Code>/.exec(res.text)?.[1]
    const msg = /<Message>([^<]{1,200})<\/Message>/.exec(res.text)?.[1]
    return new Error(
      code ? `S3 ${res.status} ${code}: ${msg ?? ''}`.trim() : `S3 returned HTTP ${res.status}`
    )
  }

  /** Upload a file in one request (S3 allows up to 5 GB). */
  async putFile(key: string, path: string, size: number, sha256Hex: string) {
    if (size > 5 * 1024 ** 3) throw new Error('The panel backup is larger than 5 GB')
    const res = await this.#send(
      'PUT',
      key,
      sha256Hex,
      { 'content-length': String(size) },
      createReadStream(path)
    )
    if (res.status < 200 || res.status > 299) throw S3Client.#error(res)
  }

  /** Delete an object; a missing object is not an error. */
  async delete(key: string) {
    const res = await this.#send('DELETE', key, sha256(''), {})
    if (res.status !== 404 && (res.status < 200 || res.status > 299)) throw S3Client.#error(res)
  }
}
