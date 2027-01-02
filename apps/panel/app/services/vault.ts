import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes } from 'node:crypto'
import env from '#start/env'

/**
 * Secrets vault (M15 part 3). Values are sealed with AES-256-GCM under a
 * vault key: VAULT_KEY when set, otherwise a key derived from APP_KEY with
 * HKDF. Each value is bound to its secret id and version (as GCM additional
 * data), so a sealed value cannot be moved to another secret or replayed as
 * an older version. Values are write-only: nothing in the panel, API, MCP or
 * copilot returns them. They are only opened to build a deploy's environment.
 */

const FORMAT = 'v1'

/** Secret names: like environment variable names. */
export const SECRET_NAME = /^[A-Z][A-Z0-9_]{0,63}$/

/** A reference inside an environment variable value: ${secret:NAME}. */
const REF = /\$\{secret:([A-Z][A-Z0-9_]{0,63})\}/g

export const MAX_SECRET_BYTES = 32 * 1024

let cached: { key: Buffer; id: string } | null = null

/** The vault key and a short id for it (so a wrong key gives a clear error). */
export function vaultKey() {
  if (cached) return cached
  const configured = env.get('VAULT_KEY')?.release()
  let key: Buffer
  if (configured) {
    key = Buffer.from(configured, 'base64')
    if (key.length !== 32) throw new Error('VAULT_KEY must be 32 bytes, base64 encoded')
  } else {
    const appKey = env.get('APP_KEY').release()
    key = Buffer.from(hkdfSync('sha256', appKey, 'rootadmin', 'rootadmin vault v1', 32))
  }
  const id = createHash('sha256').update(key).digest('hex').slice(0, 8)
  cached = { key, id }
  return cached
}

/** For tests: forget the cached key. */
export function resetVaultKey() {
  cached = null
}

const aad = (secretId: string, version: number) => Buffer.from(`${secretId}:${version}`)

export function seal(secretId: string, version: number, value: string): string {
  const { key, id } = vaultKey()
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  cipher.setAAD(aad(secretId, version))
  const body = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()])
  const tag = cipher.getAuthTag()
  return [FORMAT, id, iv.toString('base64'), tag.toString('base64'), body.toString('base64')].join(
    ':'
  )
}

export function open(secretId: string, version: number, sealed: string): string {
  const [format, keyId, iv, tag, body] = sealed.split(':')
  if (format !== FORMAT || !body) throw new Error('Unknown secret format')
  const { key, id } = vaultKey()
  if (keyId !== id) throw new Error('This secret was sealed with another vault key')
  const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64'))
  decipher.setAAD(aad(secretId, version))
  decipher.setAuthTag(Buffer.from(tag, 'base64'))
  return Buffer.concat([decipher.update(Buffer.from(body, 'base64')), decipher.final()]).toString(
    'utf8'
  )
}

/** Names of the secrets a value refers to, in order, without repeats. */
export function referencesIn(value: string): string[] {
  return [...new Set([...value.matchAll(REF)].map((m) => m[1]))]
}

/** Replace each ${secret:NAME} with its value. Every name must be in `values`. */
export function fillReferences(value: string, values: Map<string, string>): string {
  return value.replace(REF, (_m, name: string) => {
    const v = values.get(name)
    if (v === undefined) throw new Error(`Secret ${name} is not in the vault`)
    return v
  })
}

/** Shortest value worth masking: shorter ones would hide ordinary words in logs. */
const MIN_MASK = 6

/** Hide secret values in text (logs) before it is shown or sent anywhere. */
export function mask(text: string, values: Iterable<string>): string {
  const list = [...new Set(values)].filter((v) => v.length >= MIN_MASK)
  // Longest first, so a value that contains another is hidden whole.
  list.sort((a, b) => b.length - a.length)
  let out = text
  for (const v of list) out = out.split(v).join('[secret]')
  return out
}
