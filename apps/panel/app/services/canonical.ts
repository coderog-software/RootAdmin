import { createHash } from 'node:crypto'

/** JSON with sorted object keys, so equal values always give equal text. */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(value, (_key, v) =>
    v && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : v
  )
}

export function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex')
}

const SECRET_KEY = /pass(word)?|secret|token|api[_-]?key|private|credential|recovery|^code$/i

/** Deep copy with values under secret-looking keys replaced. Used for audit metadata. */
export function redact(value: unknown, depth = 0): unknown {
  if (depth > 6 || value === null || typeof value !== 'object') return value
  if (Array.isArray(value)) return value.slice(0, 50).map((v) => redact(v, depth + 1))
  return Object.fromEntries(
    Object.entries(value).map(([k, v]) => [
      k,
      SECRET_KEY.test(k) ? '[redacted]' : redact(v, depth + 1),
    ])
  )
}
