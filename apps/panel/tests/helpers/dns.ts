import { dnsApi } from '#services/dns_providers'

/**
 * Stand-ins for the DNS providers' APIs, which keep records the way each API
 * writes them. Built from the providers' own client libraries.
 */
export type Raw = Record<string, any>
export type Call = { method: string; path: string; body: any; headers: Record<string, string> }
type Reply = { status?: number; body: unknown }
export type Fake = {
  records: Raw[]
  calls: Call[]
  /** Refuse the next write. */
  failNext?: boolean
}

const TOKEN = 'good-token-123'
const reply = (body: unknown, status = 200): Reply => ({ status, body })
const no = (status: number, message: string): Reply => ({ status, body: { message } })

type Handler = (f: Fake, c: Call, url: URL) => Reply
const nextId = (f: Fake) => String(100 + f.calls.length)
const put = (f: Fake, id: string, r: Raw) => {
  f.records = f.records.map((x) => (String(x.id) === id ? { ...x, ...r } : x))
}
const drop = (f: Fake, id: string) => {
  f.records = f.records.filter((x) => String(x.id) !== id)
}

const cloudflare: Handler = (f, c, url) => {
  const fail = (code: number, message: string) =>
    reply({ success: false, errors: [{ code, message }], result: null }, code)
  if (c.headers.Authorization !== `Bearer ${TOKEN}`) return fail(403, 'Authentication error')
  if (url.pathname === '/client/v4/zones') {
    return reply({
      success: true,
      result: [
        { id: 'z1', name: 'acme.example', status: 'active' },
        { id: 'z2', name: 'new.example', status: 'pending' },
      ],
      result_info: { total_count: 2 },
    })
  }
  const [, id] = /^\/client\/v4\/zones\/z1\/dns_records(?:\/(\w+))?$/.exec(url.pathname) ?? []
  if (c.method === 'GET') {
    const name = url.searchParams.get('name')
    return reply({ success: true, result: f.records.filter((r) => r.name === name) })
  }
  if (c.method === 'DELETE') drop(f, id)
  else {
    if (c.body.type === 'SRV' && !c.body.data?.target) return fail(400, 'data is a required field')
    if (f.records.some((r) => r.name === c.body.name && r.type === 'CNAME' && r.id !== id)) {
      return fail(400, 'A CNAME record with that host already exists.')
    }
    if (id) put(f, id, c.body)
    else f.records.push({ id: nextId(f), ...c.body })
  }
  return reply({ success: true, result: {} })
}

const digitalocean: Handler = (f, c, url) => {
  if (c.headers.Authorization !== `Bearer ${TOKEN}`) return no(401, 'Unable to authenticate you')
  if (url.pathname === '/v2/domains') return reply({ domains: [{ name: 'acme.example' }] })
  const [, id] = /^\/v2\/domains\/acme\.example\/records(?:\/(\d+))?$/.exec(url.pathname) ?? []
  const full = (n: string) => (n === '@' ? 'acme.example' : `${n}.acme.example`)
  if (c.method === 'GET') {
    const name = url.searchParams.get('name')
    return reply({ domain_records: f.records.filter((r) => full(r.name) === name), links: {} })
  }
  if (c.method === 'DELETE') {
    drop(f, id)
    return { status: 204, body: '' }
  }
  if (['MX', 'SRV', 'CNAME'].includes(c.body.type)) {
    if (!c.body.data.endsWith('.')) return no(422, 'Data needs to end with a dot (.)')
    c.body.data = c.body.data.slice(0, -1)
  }
  if (id) put(f, id, c.body)
  else f.records.push({ ...c.body, id: Number(nextId(f)) })
  return reply({ domain_record: {} }, id ? 200 : 201)
}

const hetzner: Handler = (f, c, url) => {
  const fail = (status: number, message: string) => reply({ error: { code: 'x', message } }, status)
  if (c.headers.Authorization !== `Bearer ${TOKEN}`) return fail(401, 'unable to authenticate')
  if (url.pathname === '/v1/zones') {
    return reply({
      zones: [
        {
          id: 7,
          name: 'acme.example',
          mode: 'primary',
          authoritative_nameservers: { delegation_status: 'valid' },
        },
      ],
      meta: { pagination: { last_page: 1 } },
    })
  }
  const m = /^\/v1\/zones\/7\/rrsets(?:\/([^/]+)\/(\w+)(?:\/actions\/(\w+))?)?$/.exec(url.pathname)!
  if (c.method === 'GET') {
    const sets = f.records.filter((s) => s.name === url.searchParams.get('name'))
    return reply({ rrsets: sets, meta: { pagination: { last_page: 1 } } })
  }
  const name = decodeURIComponent(m[1])
  const set = f.records.find((s) => s.name === name && s.type === m[2])
  if (c.method === 'DELETE') {
    f.records = f.records.filter((s) => s !== set)
    return reply({ action: { status: 'running' } })
  }
  for (const r of c.body.records) {
    if (m[2] === 'TXT' && !/^"/.test(r.value)) return fail(422, 'TXT values must be quoted')
    if (['MX', 'SRV'].includes(m[2]) && !r.value.endsWith('.')) return fail(422, 'relative name')
  }
  if (m[3] === 'set_records') {
    if (!set) return fail(404, 'not found')
    set.records = c.body.records
  } else if (set) set.records.push(...c.body.records)
  else f.records.push({ name, type: m[2], records: c.body.records })
  return reply({ action: { status: 'success' } }, 201)
}

const porkbun: Handler = (f, c, url) => {
  const ok = (body = {}) => reply({ status: 'SUCCESS', ...body })
  if (c.headers['X-Secret-API-Key'] !== TOKEN || c.headers['X-API-Key'] !== 'key-id-123') {
    return reply({ status: 'ERROR', message: 'Invalid API key.' }, 400)
  }
  const path = url.pathname.replace('/api/json/v3', '')
  if (path === '/domain/listAll') return ok({ domains: [{ domain: 'acme.example' }] })
  const [, , action, , id] = path.split('/')
  if (action === 'retrieve') return ok({ records: f.records })
  if (action === 'delete') drop(f, id)
  else {
    const r = {
      ...c.body,
      name: c.body.name ? `${c.body.name}.acme.example` : 'acme.example',
      prio: String(c.body.prio ?? 0),
    }
    if (action === 'edit') put(f, id, r)
    else f.records.push({ id: nextId(f), ...r })
  }
  return ok()
}

/** Sets are kept as the XML they came in. */
const route53: Handler = (f, c, url) => {
  if (!/Credential=key-id-123\/\d{8}\/us-east-1\/route53\//.test(c.headers.Authorization)) {
    return { status: 403, body: '<ErrorResponse><Message>bad token</Message></ErrorResponse>' }
  }
  if (url.pathname === '/2013-04-01/hostedzone') {
    const zone = (id: string, priv: boolean) =>
      `<HostedZone><Id>/hostedzone/${id}</Id><Name>acme.example.</Name><Config><PrivateZone>${priv}</PrivateZone></Config></HostedZone>`
    return reply(
      `<R><HostedZones>${zone('ZP', true)}${zone('Z1', false)}</HostedZones><IsTruncated>false</IsTruncated></R>`
    )
  }
  if (c.method === 'GET') {
    const from = url.searchParams.get('name')!
    const list = f.records.filter((s) => s.name >= from).map((s) => s.xml)
    return reply(`<R><ResourceRecordSets>${list.join('')}</ResourceRecordSets></R>`)
  }
  for (const [, action, xml] of String(c.body).matchAll(
    /<Action>(\w+)<\/Action>(<ResourceRecordSet>.*?<\/ResourceRecordSet>)/g
  )) {
    const name = /<Name>(.*?)<\/Name>/.exec(xml)![1]
    const type = /<Type>(.*?)<\/Type>/.exec(xml)![1]
    const old = f.records.find((s) => s.name === name && s.type === type)
    if (action === 'DELETE' && old?.xml !== xml) {
      return { status: 400, body: '<E><Message>values do not match</Message></E>' }
    }
    f.records = f.records.filter((s) => s !== old)
    if (action === 'UPSERT') f.records.push({ name, type, xml })
  }
  return reply('<R/>')
}

const hosts: Record<string, Handler> = {
  'api.cloudflare.com': cloudflare,
  'api.digitalocean.com': digitalocean,
  'api.hetzner.cloud': hetzner,
  'api.porkbun.com': porkbun,
  'route53.amazonaws.com': route53,
}

export const LOGINS: Record<string, { token: string; keyId?: string }> = {
  cloudflare: { token: TOKEN },
  digitalocean: { token: TOKEN },
  hetzner: { token: TOKEN },
  porkbun: { token: TOKEN, keyId: 'key-id-123' },
  route53: { token: TOKEN, keyId: 'key-id-123' },
}

/** Take the place of every provider. Call `restore` afterwards. */
export function fakeDns() {
  const fake: Fake = { records: [], calls: [] }
  const real = dnsApi.request
  dnsApi.request = async (target, opts = {}) => {
    const url = new URL(target)
    const text = opts.body ?? ''
    const call: Call = {
      method: opts.method ?? 'GET',
      path: url.pathname + url.search,
      body: text.startsWith('{') ? JSON.parse(text) : text,
      headers: opts.headers ?? {},
    }
    fake.calls.push(call)
    const read = call.method === 'GET' || /retrieve|listAll/.test(call.path)
    const failing = fake.failNext && !read && call.method !== 'DELETE'
    if (failing) fake.failNext = false
    const out = failing ? no(500, 'broken') : hosts[url.hostname](fake, call, url)
    return {
      status: out.status ?? 200,
      body: typeof out.body === 'string' ? out.body : JSON.stringify(out.body),
      latencyMs: 1,
      headers: {},
      truncated: false,
    }
  }
  return Object.assign(fake, { restore: () => (dnsApi.request = real) })
}
