import { createHash, createHmac } from 'node:crypto'
import type { Credential } from '#models/connection'
import { safeRequest } from '#services/safe_http'

/**
 * DNS providers. Each one reads and changes the records at one name and hides
 * how its API writes names and values. Nothing here knows about email, sites
 * or where a login comes from: an adapter gets a function that returns the
 * login, so a sign-in with OAuth can take the place of a token.
 */

/** Replaceable in tests. */
export const dnsApi = { request: safeRequest }

/** `active`: the provider sees that the domain uses its name servers. */
export type Zone = { id: string; name: string; active: boolean }
export type RecordType = 'A' | 'AAAA' | 'CNAME' | 'MX' | 'TXT' | 'SRV'
/**
 * Values are written as in dnsRecords(): "10 mail.example.com" for MX,
 * "0 1 993 mail.example.com" for SRV, plain text for TXT, no last dot.
 */
export type Rec = {
  id?: string
  type: string
  name: string
  value: string
  /** Visitors reach the provider's own network instead of this address. */
  proxied?: boolean
  /** Made by a feature of the provider; its API does not let us change it. */
  locked?: boolean
}
export type Change = { name: string; type: RecordType; value: string; proxied?: boolean }

export interface DnsProvider {
  zones(): Promise<Zone[]>
  /** Everything at exactly this name. */
  records(zone: Zone, name: string): Promise<Rec[]>
  /** Puts `add` in the place of `remove`, which are records at the same name. */
  change(zone: Zone, remove: Rec[], add: Change): Promise<void>
}

type Login = () => Promise<Credential>
type Answer = { status: number; body: string }
const TTL = 600

const bare = (host: string) => host.toLowerCase().replace(/\.$/, '')
const relative = (name: string, zone: string) =>
  name === zone ? '' : name.slice(0, -(zone.length + 1))
const absolute = (name: string, zone: string) =>
  name === '' || name === '@' ? zone : `${name.toLowerCase()}.${zone}`

/** Zone file form: quoted, in pieces of at most 255 characters. */
export function quoteTxt(text: string) {
  const parts = text.match(/[^]{1,255}/g) ?? ['']
  return parts.map((p) => `"${p.replace(/["\\]/g, '\\$&')}"`).join(' ')
}
export function unquoteTxt(text: string) {
  if (!text.startsWith('"')) return text
  return [...text.matchAll(/"((?:[^"\\]|\\.)*)"/g)]
    .map((m) => m[1].replace(/\\(.)/g, '$1'))
    .join('')
}
/** A value as zone files have it, in our form, and back. */
const fromZoneFile = (type: string, value: string) =>
  type === 'TXT' ? unquoteTxt(value) : ['MX', 'SRV', 'CNAME'].includes(type) ? bare(value) : value
const toZoneFile = ({ type, value }: Change) =>
  type === 'TXT' ? quoteTxt(value) : ['MX', 'SRV', 'CNAME'].includes(type) ? `${value}.` : value
/** "10 host" as its number and the rest. */
const split = (value: string): [number, string] => {
  const at = value.indexOf(' ')
  return [Number(value.slice(0, at)), value.slice(at + 1)]
}

async function send(
  service: string,
  url: string,
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
  headers: Record<string, string>,
  body?: string
): Promise<Answer> {
  let res
  try {
    res = await dnsApi.request(url, {
      method,
      headers: {
        'User-Agent': 'RootAdmin',
        ...(body === undefined ? {} : { 'Content-Length': String(Buffer.byteLength(body)) }),
        ...headers,
      },
      body,
      timeoutMs: 20_000,
      maxBytes: 4 * 1024 * 1024,
    })
  } catch (error) {
    throw new Error(`${service} did not answer: ${(error as Error).message}`)
  }
  if (res.truncated) throw new Error(`${service} sent a longer answer than expected`)
  return res
}

function refuse(service: string, needs: string, status: number, said: string | undefined): never {
  const words = said ? `: ${said.replace(/\s+/g, ' ').slice(0, 300)}` : ''
  if (status === 401 || status === 403) {
    throw new Error(`${service} refused the login${words}. It needs ${needs}.`)
  }
  if (status === 429) throw new Error(`${service} gets too many requests; try again in a minute`)
  throw new Error(`${service} answered ${status}${words}`)
}

/** Calls to a JSON API that signs in with a bearer token. */
function json(
  service: string,
  base: string,
  needs: string,
  login: Login,
  errorOf: (body: any) => string | undefined
) {
  return async <T>(
    method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
    path: string,
    input?: object
  ): Promise<T> => {
    const { token } = await login()
    const res = await send(
      service,
      base + path,
      method,
      {
        Authorization: `Bearer ${token}`,
        Accept: 'application/json',
        ...(input ? { 'Content-Type': 'application/json' } : {}),
      },
      input && JSON.stringify(input)
    )
    let body: any = null
    try {
      body = res.body ? JSON.parse(res.body) : null
    } catch {
      // Not JSON: the status says enough.
    }
    if (res.status < 200 || res.status > 299) refuse(service, needs, res.status, errorOf(body))
    return body as T
  }
}

/** All pages of a list. */
async function pages<T>(one: (page: number) => Promise<{ items: T[]; more: boolean }>) {
  const all: T[] = []
  for (let page = 1; page <= 100; page++) {
    const { items, more } = await one(page)
    all.push(...items)
    if (!more || !items.length) break
  }
  return all
}

/**
 * For APIs where every record has an id. One record is changed in place, so
 * the name is never empty. Another type has to go first (a CNAME stands
 * alone), and comes back when the new record is refused.
 */
async function oneByOne(
  remove: Rec[],
  add: Change,
  api: {
    create(r: Change): Promise<unknown>
    update(id: string, r: Change): Promise<unknown>
    delete(id: string): Promise<unknown>
  }
) {
  const [first, ...rest] = remove
  if (!first) {
    await api.create(add)
  } else if (first.type === add.type) {
    await api.update(first.id!, add)
  } else {
    await api.delete(first.id!)
    try {
      await api.create(add)
    } catch (error) {
      await api.create({ ...first, type: first.type as RecordType })
      throw error
    }
  }
  for (const r of rest) await api.delete(r.id!)
}

function cloudflare(login: Login): DnsProvider {
  const call = json(
    'Cloudflare',
    'https://api.cloudflare.com/client/v4',
    'a token with the permissions Zone: Read and DNS: Edit for the domain',
    login,
    (b) => b?.errors?.[0]?.error_chain?.[0]?.message ?? b?.errors?.[0]?.message
  )
  type Raw = {
    id: string
    type: string
    name: string
    content?: string
    priority?: number
    proxied?: boolean
    data?: { priority: number; weight: number; port: number; target: string }
    meta?: { read_only?: boolean }
  }
  const value = (r: Raw) => {
    if (r.type === 'MX') return `${r.priority ?? 0} ${bare(r.content ?? '')}`
    if (r.type === 'SRV' && r.data) {
      return `${r.data.priority ?? 0} ${r.data.weight ?? 0} ${r.data.port} ${bare(r.data.target)}`
    }
    return fromZoneFile(r.type, r.content ?? '')
  }
  const body = (r: Change) => {
    const common = { type: r.type, name: r.name, ttl: 1 }
    if (r.type === 'MX') {
      const [priority, content] = split(r.value)
      return { ...common, content, priority }
    }
    if (r.type === 'SRV') {
      const [priority, weight, port, target] = r.value.split(' ')
      return {
        ...common,
        data: { priority: Number(priority), weight: Number(weight), port: Number(port), target },
      }
    }
    if (r.type === 'TXT') return { ...common, content: quoteTxt(r.value) }
    // Mail cannot pass their proxy, and Caddy needs to be reached to get certificates.
    return { ...common, content: r.value, proxied: r.proxied ?? false }
  }
  return {
    zones: () =>
      pages(async (page) => {
        const out = await call<{ result: any[]; result_info?: { total_count?: number } }>(
          'GET',
          `/zones?per_page=50&page=${page}`
        )
        return {
          items: out.result.map((z) => ({
            id: z.id,
            name: bare(z.name),
            active: z.status === 'active',
          })),
          more: page * 50 < (out.result_info?.total_count ?? 0),
        }
      }),
    async records(zone, name) {
      const out = await call<{ result: Raw[] }>(
        'GET',
        `/zones/${zone.id}/dns_records?name=${encodeURIComponent(name)}&per_page=100`
      )
      return out.result
        .filter((r) => bare(r.name) === name)
        .map((r) => ({
          id: r.id,
          type: r.type,
          name,
          value: value(r),
          ...(r.proxied ? { proxied: true } : {}),
          ...(r.meta?.read_only ? { locked: true } : {}),
        }))
    },
    change: (zone, remove, add) =>
      oneByOne(remove, add, {
        create: (r) => call('POST', `/zones/${zone.id}/dns_records`, body(r)),
        update: (id, r) => call('PATCH', `/zones/${zone.id}/dns_records/${id}`, body(r)),
        delete: (id) => call('DELETE', `/zones/${zone.id}/dns_records/${id}`),
      }),
  }
}

function digitalocean(login: Login): DnsProvider {
  const call = json(
    'DigitalOcean',
    'https://api.digitalocean.com/v2',
    'a token that may read and change domains (domain: create, read, update and delete)',
    login,
    (b) => b?.message
  )
  type Raw = {
    id: number
    type: string
    name: string
    data: string
    priority: number | null
    port: number | null
    weight: number | null
  }
  const body = (zone: Zone, r: Change) => {
    const common = { type: r.type, name: relative(r.name, zone.name) || '@', ttl: TTL }
    if (r.type === 'MX') {
      const [priority, host] = split(r.value)
      return { ...common, priority, data: `${host}.` }
    }
    if (r.type === 'SRV') {
      const [priority, weight, port, target] = r.value.split(' ')
      return {
        ...common,
        priority: Number(priority),
        weight: Number(weight),
        port: Number(port),
        data: `${target}.`,
      }
    }
    return { ...common, data: r.type === 'CNAME' ? `${r.value}.` : r.value }
  }
  const value = (zone: Zone, r: Raw) => {
    const host = r.data === '@' ? zone.name : bare(r.data)
    if (r.type === 'MX') return `${r.priority ?? 0} ${host}`
    if (r.type === 'SRV') return `${r.priority ?? 0} ${r.weight ?? 0} ${r.port} ${host}`
    return r.type === 'CNAME' ? host : fromZoneFile(r.type, r.data)
  }
  return {
    zones: () =>
      pages(async (page) => {
        const out = await call<{ domains: { name: string }[]; links?: { pages?: any } }>(
          'GET',
          `/domains?per_page=200&page=${page}`
        )
        return {
          items: out.domains.map((d) => ({ id: d.name, name: bare(d.name), active: true })),
          more: Boolean(out.links?.pages?.next),
        }
      }),
    async records(zone, name) {
      const list = await pages<Raw>(async (page) => {
        const out = await call<{ domain_records: Raw[]; links?: { pages?: any } }>(
          'GET',
          `/domains/${zone.id}/records?name=${encodeURIComponent(name)}&per_page=200&page=${page}`
        )
        return { items: out.domain_records, more: Boolean(out.links?.pages?.next) }
      })
      return list
        .filter((r) => absolute(r.name, zone.name) === name)
        .map((r) => ({ id: String(r.id), type: r.type, name, value: value(zone, r) }))
    },
    change: (zone, remove, add) =>
      oneByOne(remove, add, {
        create: (r) => call('POST', `/domains/${zone.id}/records`, body(zone, r)),
        update: (id, r) => call('PUT', `/domains/${zone.id}/records/${id}`, body(zone, r)),
        delete: (id) => call('DELETE', `/domains/${zone.id}/records/${id}`),
      }),
  }
}

/** Hetzner keeps all records of one name and type together, as a set. */
function hetzner(login: Login): DnsProvider {
  const call = json(
    'Hetzner',
    'https://api.hetzner.cloud/v1',
    'a Cloud API token with read and write access to the project of the domain',
    login,
    (b) => b?.error?.message
  )
  type RawSet = { name: string; type: string; records: { value: string }[] }
  const done = (out: { action?: { status?: string } } | null) => {
    if (out?.action?.status === 'error') throw new Error('Hetzner could not make the change')
  }
  return {
    zones: () =>
      pages(async (page) => {
        const out = await call<{ zones: any[]; meta?: any }>(
          'GET',
          `/zones?per_page=50&page=${page}`
        )
        return {
          items: out.zones
            .filter((z) => z.mode !== 'secondary')
            .map((z) => ({
              id: String(z.id),
              name: bare(z.name),
              active: !['invalid', 'lame', 'unregistered'].includes(
                z.authoritative_nameservers?.delegation_status
              ),
            })),
          more: page < (out.meta?.pagination?.last_page ?? 1),
        }
      }),
    async records(zone, name) {
      const label = relative(name, zone.name) || '@'
      const out = await call<{ rrsets: RawSet[] }>(
        'GET',
        `/zones/${zone.id}/rrsets?name=${encodeURIComponent(label)}&per_page=50`
      )
      return out.rrsets
        .filter((s) => s.name === label)
        .flatMap((s) =>
          s.records.map((r) => ({ type: s.type, name, value: fromZoneFile(s.type, r.value) }))
        )
    },
    async change(zone, remove, add) {
      const set = (type: string) =>
        `/zones/${zone.id}/rrsets/${encodeURIComponent(relative(add.name, zone.name) || '@')}/${type}`
      const put = (r: Change) =>
        call<any>('POST', `${set(r.type)}/actions/add_records`, {
          records: [{ value: toZoneFile(r) }],
        }).then(done)
      if (!remove.length) return put(add)
      const other = remove.find((r) => r.type !== add.type)
      if (other) {
        done(await call('DELETE', set(other.type)))
        try {
          await put(add)
        } catch (error) {
          await put({ name: add.name, type: other.type as RecordType, value: other.value })
          throw error
        }
        return
      }
      const gone = new Set(remove.map((r) => r.value))
      const now = await this.records(zone, add.name)
      const keep = now.filter((r) => r.type === add.type && !gone.has(r.value))
      const values = [...keep.map((r) => ({ ...add, value: r.value })), add].map(toZoneFile)
      done(
        await call('POST', `${set(add.type)}/actions/set_records`, {
          records: [...new Set(values)].map((value) => ({ value })),
        })
      )
    },
  }
}

function porkbun(login: Login): DnsProvider {
  const needs = 'an API key and its secret key, and API access turned on for the domain'
  const call = async <T>(path: string, input: object = {}): Promise<T> => {
    const { token, keyId } = await login()
    const res = await send(
      'Porkbun',
      `https://api.porkbun.com/api/json/v3${path}`,
      'POST',
      {
        'Content-Type': 'application/json',
        'X-API-Key': keyId ?? '',
        'X-Secret-API-Key': token,
      },
      JSON.stringify(input)
    )
    let body: any = null
    try {
      body = JSON.parse(res.body)
    } catch {
      // Not JSON: the status says enough.
    }
    if (res.status !== 200 || body?.status !== 'SUCCESS') {
      refuse('Porkbun', needs, res.status, body?.message)
    }
    return body as T
  }
  type Raw = { id: string; type: string; name: string; content: string; prio: string | null }
  const value = (r: Raw) =>
    ['MX', 'SRV'].includes(r.type)
      ? `${Number(r.prio ?? 0)} ${bare(r.content)}`
      : fromZoneFile(r.type, r.content)
  const body = (zone: Zone, r: Change) => {
    const common = { type: r.type, name: relative(r.name, zone.name), ttl: TTL }
    if (r.type !== 'MX' && r.type !== 'SRV') return { ...common, content: r.value }
    const [prio, content] = split(r.value)
    return { ...common, prio, content }
  }
  return {
    zones: async () => {
      const all: Zone[] = []
      for (let start = 0; start < 100_000; start += 1000) {
        const { domains } = await call<{ domains: { domain: string }[] }>('/domain/listAll', {
          start: String(start),
        })
        all.push(
          ...domains.map((d) => ({ id: bare(d.domain), name: bare(d.domain), active: true }))
        )
        if (domains.length < 1000) break
      }
      return all
    },
    async records(zone, name) {
      const { records } = await call<{ records: Raw[] }>(`/dns/retrieve/${zone.id}`)
      return records
        .filter((r) => bare(r.name) === name)
        .map((r) => ({ id: String(r.id), type: r.type, name, value: value(r) }))
    },
    change: (zone, remove, add) =>
      oneByOne(remove, add, {
        create: (r) => call(`/dns/create/${zone.id}`, body(zone, r)),
        update: (id, r) => call(`/dns/edit/${zone.id}/${id}`, body(zone, r)),
        delete: (id) => call(`/dns/delete/${zone.id}/${id}`),
      }),
  }
}

const hmac = (key: Buffer | string, data: string) => createHmac('sha256', key).update(data).digest()
const sha256 = (data: string) => createHash('sha256').update(data).digest('hex')

/** AWS Signature Version 4. Route 53 is one service for the world, in us-east-1. */
export function signAws(
  login: Credential,
  method: string,
  path: string,
  query: string,
  body: string,
  now = new Date()
): Record<string, string> {
  const host = 'route53.amazonaws.com'
  const at = now.toISOString().replace(/[-:]|\.\d{3}/g, '')
  const scope = `${at.slice(0, 8)}/us-east-1/route53/aws4_request`
  const canon = [
    method,
    path,
    query,
    `host:${host}\nx-amz-date:${at}\n`,
    'host;x-amz-date',
    sha256(body),
  ].join('\n')
  let key = hmac(`AWS4${login.token}`, at.slice(0, 8))
  for (const part of ['us-east-1', 'route53', 'aws4_request']) key = hmac(key, part)
  const signature = createHmac('sha256', key)
    .update(`AWS4-HMAC-SHA256\n${at}\n${scope}\n${sha256(canon)}`)
    .digest('hex')
  return {
    'X-Amz-Date': at,
    'Authorization': `AWS4-HMAC-SHA256 Credential=${login.keyId}/${scope}, SignedHeaders=host;x-amz-date, Signature=${signature}`,
  }
}

const unxml = (s: string) =>
  s
    .replace(/&#(x?)([0-9a-f]+);/gi, (_, hex, n) =>
      String.fromCodePoint(Number.parseInt(n, hex ? 16 : 10))
    )
    .replaceAll('&quot;', '"')
    .replaceAll('&apos;', "'")
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&amp;', '&')
const xml = (s: string) =>
  s
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
const tags = (text: string, tag: string) =>
  [...text.matchAll(new RegExp(`<${tag}>([^]*?)</${tag}>`, 'g'))].map((m) => m[1])
const tag = (text: string, name: string) => {
  const found = tags(text, name)[0]
  return found === undefined ? undefined : unxml(found)
}

/** Route 53 keeps sets too, and changes several of them in one step. */
function route53(login: Login): DnsProvider {
  const needs =
    'an access key that may use route53:ListHostedZones, ListResourceRecordSets and ChangeResourceRecordSets'
  const call = async (method: 'GET' | 'POST', path: string, query = '', body = '') => {
    const headers = signAws(await login(), method, path, query, body)
    const res = await send(
      'Route 53',
      `https://route53.amazonaws.com${path}${query ? `?${query}` : ''}`,
      method,
      { ...headers, ...(body ? { 'Content-Type': 'text/xml' } : {}) },
      body || undefined
    )
    if (res.status !== 200) refuse('Route 53', needs, res.status, tag(res.body, 'Message'))
    return res.body
  }
  /** Sorted by name, with every character AWS wants encoded. */
  const params = (o: Record<string, string>) =>
    Object.keys(o)
      .sort()
      .map(
        (k) =>
          `${k}=${encodeURIComponent(o[k]).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)}`
      )
      .join('&')
  /** Sets at one name. Wildcards come back as \052. */
  const sets = async (zone: Zone, name: string) => {
    const text = await call(
      'GET',
      `/2013-04-01/hostedzone/${zone.id}/rrset`,
      params({ name: `${name}.`, maxitems: '100' })
    )
    return tags(text, 'ResourceRecordSet').filter(
      (s) => bare(tag(s, 'Name') ?? '').replace('\\052', '*') === name
    )
  }
  return {
    async zones() {
      const all: Zone[] = []
      let marker = ''
      for (let i = 0; i < 100; i++) {
        const text = await call(
          'GET',
          '/2013-04-01/hostedzone',
          params({ maxitems: '100', ...(marker ? { marker } : {}) })
        )
        for (const z of tags(text, 'HostedZone')) {
          if (tag(z, 'PrivateZone') === 'true') continue
          all.push({
            id: tag(z, 'Id')!.replace('/hostedzone/', ''),
            name: bare(tag(z, 'Name')!),
            active: true,
          })
        }
        marker = tag(text, 'NextMarker') ?? ''
        if (tag(text, 'IsTruncated') !== 'true' || !marker) break
      }
      return all
    },
    async records(zone, name) {
      const list = await sets(zone, name)
      return list.flatMap((s): Rec[] => {
        const type = tag(s, 'Type')!
        const alias = tag(s, 'DNSName')
        // Aliases and sets with a routing policy are more than a value.
        const locked = alias !== undefined || tag(s, 'SetIdentifier') !== undefined
        if (alias !== undefined) return [{ type, name, value: `alias of ${bare(alias)}`, locked }]
        return tags(s, 'Value').map((v) => ({
          type,
          name,
          value: fromZoneFile(type, unxml(v)),
          ...(locked ? { locked } : {}),
        }))
      })
    },
    async change(zone, remove, add) {
      const now = await sets(zone, add.name)
      const change = (action: string, type: string, ttl: string, values: string[]) =>
        `<Change><Action>${action}</Action><ResourceRecordSet><Name>${xml(add.name)}.</Name><Type>${type}</Type><TTL>${ttl}</TTL><ResourceRecords>${values
          .map((v) => `<ResourceRecord><Value>${v}</Value></ResourceRecord>`)
          .join('')}</ResourceRecords></ResourceRecordSet></Change>`
      const changes: string[] = []
      for (const s of now) {
        const type = tag(s, 'Type')!
        if (type !== add.type && remove.some((r) => r.type === type)) {
          changes.push(change('DELETE', type, tag(s, 'TTL') ?? String(TTL), tags(s, 'Value')))
        }
      }
      const same = now.find((s) => tag(s, 'Type') === add.type)
      const gone = new Set(remove.map((r) => r.value))
      const keep = (same ? tags(same, 'Value') : []).filter(
        (v) => !gone.has(fromZoneFile(add.type, unxml(v)))
      )
      const values = [...new Set([...keep, xml(toZoneFile(add))])]
      changes.push(change('UPSERT', add.type, (same && tag(same, 'TTL')) || String(TTL), values))
      await call(
        'POST',
        `/2013-04-01/hostedzone/${zone.id}/rrset`,
        '',
        `<?xml version="1.0" encoding="UTF-8"?><ChangeResourceRecordSetsRequest xmlns="https://route53.amazonaws.com/doc/2013-04-01/"><ChangeBatch><Changes>${changes.join('')}</Changes></ChangeBatch></ChangeResourceRecordSetsRequest>`
      )
    },
  }
}

export const PROVIDERS = {
  cloudflare: {
    label: 'Cloudflare',
    open: cloudflare,
    token: 'API token',
    keyId: null,
    help: 'In Cloudflare: My Profile, API Tokens, Create Token, template "Edit zone DNS". Choose only the domains RootAdmin may change.',
  },
  route53: {
    label: 'Amazon Route 53',
    open: route53,
    token: 'Secret access key',
    keyId: 'Access key ID',
    help: 'In AWS IAM, make a user that may only use route53:ListHostedZones, route53:ListResourceRecordSets and route53:ChangeResourceRecordSets, and an access key for it.',
  },
  digitalocean: {
    label: 'DigitalOcean',
    open: digitalocean,
    token: 'API token',
    keyId: null,
    help: 'In DigitalOcean: API, Generate New Token, custom scopes, all four under "domain".',
  },
  hetzner: {
    label: 'Hetzner',
    open: hetzner,
    token: 'API token',
    keyId: null,
    help: 'In the Hetzner Console, in the project that has the DNS zone: Security, API tokens, Read & Write. The token can change the whole project, so keep DNS in a project of its own. The old dns.hetzner.com is not supported.',
  },
  porkbun: {
    label: 'Porkbun',
    open: porkbun,
    token: 'Secret API key',
    keyId: 'API key',
    help: 'In Porkbun: Account, API Access. Then turn on API Access for each domain, in its details.',
  },
} as const satisfies Record<
  string,
  {
    label: string
    open: (login: Login) => DnsProvider
    token: string
    keyId: string | null
    help: string
  }
>
export type ProviderId = keyof typeof PROVIDERS
export const PROVIDER_IDS = Object.keys(PROVIDERS) as ProviderId[]
export const isProvider = (id: string): id is ProviderId => id in PROVIDERS
