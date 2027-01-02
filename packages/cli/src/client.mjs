// @ts-check

/** Minimal client for the RootAdmin REST API (fetch only). */
export class Client {
  /** @param {{ url: string, token: string, fetch?: typeof fetch }} opts */
  constructor(opts) {
    this.url = opts.url.replace(/\/+$/, '')
    this.token = opts.token
    this.fetch = opts.fetch ?? globalThis.fetch
  }

  /**
   * @param {string} method
   * @param {string} path
   * @param {unknown} [body]
   * @param {Record<string, string>} [headers]
   */
  async request(method, path, body, headers = {}) {
    const res = await this.fetch(`${this.url}/api/v1${path}`, {
      method,
      headers: {
        'Accept': 'application/json',
        'Authorization': `Bearer ${this.token}`,
        'User-Agent': 'rootadmin-cli/0.5.0',
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        ...headers,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(30_000),
    })
    const text = await res.text()
    /** @type {any} */
    let data = null
    try {
      data = text ? JSON.parse(text) : null
    } catch {
      data = { error: text.slice(0, 200) }
    }
    if (!res.ok) {
      const detail =
        data?.error ??
        data?.errors?.map((/** @type {{message: string}} */ e) => e.message).join('; ') ??
        res.statusText
      const error = new Error(`${res.status}: ${detail}`)
      Object.assign(error, { status: res.status })
      throw error
    }
    return data
  }

  me() {
    return this.request('GET', '/me')
  }
  catalog() {
    return this.request('GET', '/operations/catalog').then((r) => r.data)
  }
  servers() {
    return this.request('GET', '/servers').then((r) => r.data)
  }
  operations(status = '') {
    const q = status ? `?status=${encodeURIComponent(status)}` : ''
    return this.request('GET', `/operations${q}`).then((r) => r.data)
  }
  /** @param {string} id */
  operation(id) {
    return this.request('GET', `/operations/${encodeURIComponent(id)}`).then((r) => r.data)
  }
  /** @param {string} id */
  cancel(id) {
    return this.request('POST', `/operations/${encodeURIComponent(id)}/cancel`).then((r) => r.data)
  }
  /**
   * @param {string} name
   * @param {Record<string, unknown>} input
   * @param {string} [idempotencyKey]
   */
  run(name, input, idempotencyKey) {
    return this.request(
      'POST',
      '/operations',
      { name, input },
      idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {}
    ).then((r) => r.data)
  }

  /** Poll until the operation stops moving or `ms` passes. */
  async wait(/** @type {string} */ id, ms = 120_000, every = 1000) {
    const deadline = Date.now() + ms
    for (;;) {
      const op = await this.operation(id)
      if (!['queued', 'running'].includes(op.status) || Date.now() >= deadline) return op
      await new Promise((r) => setTimeout(r, every))
    }
  }
}

/**
 * Parse `key=value` pairs into operation input. `true`/`false` become
 * booleans; everything else stays a string (the server validates types).
 * @param {string[]} pairs
 */
export function parseInput(pairs) {
  /** @type {Record<string, string | boolean>} */
  const out = {}
  for (const pair of pairs) {
    const i = pair.indexOf('=')
    if (i < 1) throw new Error(`Expected key=value, got "${pair}"`)
    const key = pair.slice(0, i)
    const value = pair.slice(i + 1)
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') {
      throw new Error(`Invalid key "${key}"`)
    }
    out[key] = value === 'true' ? true : value === 'false' ? false : value
  }
  return out
}
