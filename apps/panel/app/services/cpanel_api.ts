import { safeRequest } from '#services/safe_http'

/**
 * A cPanel account reached with an API token (M18, cPanel import option B).
 * Only the calls the import needs: UAPI over /execute and two cPanel API 2
 * calls (listing full backups, moving a file) that UAPI lacks. The token goes
 * in the documented `Authorization: cpanel user:token` header, only to the
 * account's own host, through the SSRF-guarded client.
 */

export type CpanelAccount = { host: string; port: number; user: string; token: string }

type Transport = (
  url: string,
  headers: Record<string, string>
) => Promise<{ status: number; body: string }>
let transport: Transport | null = null

/** Tests answer cPanel calls themselves. */
export function useCpanelTransport(t: Transport | null) {
  transport = t
}

const HOST = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$/
export const USER = /^[a-z][a-z0-9_-]{0,31}$/i

/** Throws unless the host is a plain public DNS name (the check of its address comes later). */
export function checkAccount(a: CpanelAccount) {
  if (!HOST.test(a.host)) throw new Error('Enter the cPanel host name, such as server1.example.com')
  if (!USER.test(a.user)) throw new Error('Enter the cPanel user name')
  if (!/^[A-Z0-9]{20,64}$/i.test(a.token))
    throw new Error('That does not look like a cPanel API token')
  if (!Number.isInteger(a.port) || a.port < 1 || a.port > 65535) throw new Error('Bad port')
}

async function get(a: CpanelAccount, path: string, params: Record<string, string>) {
  const url = `https://${a.host}:${a.port}${path}?${new URLSearchParams(params)}`
  const headers = { Authorization: `cpanel ${a.user}:${a.token}`, Accept: 'application/json' }
  const res = transport
    ? await transport(url, headers)
    : await safeRequest(url, { headers, timeoutMs: 60_000, maxBytes: 2 * 1024 * 1024 })
  if (res.status === 401 || res.status === 403) {
    throw new Error('cPanel refused the token: check the user name and token')
  }
  if (res.status !== 200) throw new Error(`cPanel answered ${res.status}`)
  try {
    return JSON.parse(res.body) as any
  } catch {
    throw new Error('cPanel did not answer with JSON: check the host and port (usually 2083)')
  }
}

/** A UAPI call; throws with cPanel's own error text when it fails. */
export async function uapi(
  a: CpanelAccount,
  module: string,
  func: string,
  params: Record<string, string> = {}
) {
  const body = await get(a, `/execute/${module}/${func}`, params)
  if (!body || body.status !== 1) {
    const errs = Array.isArray(body?.errors) ? body.errors.join('; ') : ''
    throw new Error(`cPanel ${module}::${func} failed${errs ? `: ${errs.slice(0, 300)}` : ''}`)
  }
  return body.data
}

/** A cPanel API 2 call (json-api), for the two functions UAPI has no match for. */
export async function api2(
  a: CpanelAccount,
  module: string,
  func: string,
  params: Record<string, string> = {}
) {
  const body = await get(a, '/json-api/cpanel', {
    cpanel_jsonapi_user: a.user,
    cpanel_jsonapi_apiversion: '2',
    cpanel_jsonapi_module: module,
    cpanel_jsonapi_func: func,
    ...params,
  })
  const r = body?.cpanelresult
  if (!r || r.error || r.event?.result !== 1) {
    throw new Error(
      `cPanel ${module}::${func} failed${r?.error ? `: ${String(r.error).slice(0, 300)}` : ''}`
    )
  }
  return (r.data ?? []) as any[]
}

/** Full backups in the home folder, as cPanel lists them. */
export async function listFullBackups(a: CpanelAccount) {
  const rows = await api2(a, 'Backups', 'listfullbackups')
  return rows
    .filter((r) => typeof r?.file === 'string')
    .map((r) => ({
      file: String(r.file),
      status: String(r.status ?? ''),
      time: Number(r.time) || 0,
    }))
}
