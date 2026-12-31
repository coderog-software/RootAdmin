import logger from '@adonisjs/core/services/logger'
import { DateTime } from 'luxon'
import Connection from '#models/connection'
import Domain from '#models/domain'
import MailDomain from '#models/mail_domain'
import MailServer from '#models/mail_server'
import Project from '#models/project'
import Server from '#models/server'
import { systemActor } from '#services/actor'
import {
  type Change,
  type DnsProvider,
  PROVIDERS,
  type Rec,
  type Zone,
  isProvider,
} from '#services/dns_providers'
import {
  checkDkim,
  checkDmarc,
  checkMx,
  checkSpf,
  checkSrv,
  dnsRecords,
  look,
  mailDns,
  publicAddress,
  serverAddress,
} from '#services/mail_dns'
import engine from '#services/operation_engine'

/**
 * DNS records at a connected provider. RootAdmin knows which records a name
 * needs; this finds the login that has the domain, compares, and adds what is
 * missing. A record that is there with another value is never changed unless a
 * person asks for that one record: it may be where live mail goes today.
 */

type Want = Change & {
  key: string
  required: boolean
  why: string
  /** Mail does not pass a provider's own network. */
  direct?: boolean
}
type Target = { wants: Want[]; host: string; ip: string | null; dkim: string | null }
export type StepState = 'ok' | 'missing' | 'wrong' | 'blocked'
type Step = Want & { state: StepState; found: string[]; note?: string; remove: Rec[]; next: string }

const labelOf = (provider: string) => (isProvider(provider) ? PROVIDERS[provider].label : provider)

export function openProvider(row: Connection): DnsProvider {
  if (!isProvider(row.provider)) throw new Error(`${row.provider} is not a DNS provider here`)
  // One place decides what a login is. An OAuth sign-in would refresh here.
  return PROVIDERS[row.provider].open(async () => row.revealCredential())
}

/** Ask the provider which domains the login can change. */
export async function refreshZones(row: Connection) {
  try {
    const zones = await openProvider(row).zones()
    row.merge({ zones: JSON.stringify(zones), lastError: null, checkedAt: DateTime.now() })
    return zones
  } catch (error) {
    row.merge({ lastError: (error as Error).message.slice(0, 1000), checkedAt: DateTime.now() })
    throw error
  } finally {
    if (row.$isPersisted) await row.save()
  }
}

export type Place = { row: Connection; zone: Zone }

/** The connection that has this name: the closest zone, a working one first. */
export function placeOf(rows: Connection[], name: string): Place | null {
  let best: Place | null = null
  for (const row of rows) {
    for (const zone of row.zoneList) {
      if (name !== zone.name && !name.endsWith(`.${zone.name}`)) continue
      const longer = zone.name.length - (best?.zone.name.length ?? 0)
      if (!best || longer > 0 || (longer === 0 && zone.active && !best.zone.active)) {
        best = { row, zone }
      }
    }
  }
  return best
}

/** Like placeOf, but asks the providers again when nobody has the name. */
async function findPlace(name: string): Promise<Place> {
  const rows = await Connection.query().orderBy('created_at')
  if (!rows.length) throw new Error('No DNS provider is connected yet')
  const known = placeOf(rows, name)
  if (known) return known
  const problems: string[] = []
  for (const row of rows) {
    await refreshZones(row).catch((e: Error) => problems.push(e.message))
  }
  const found = placeOf(rows, name)
  if (found) return found
  throw new Error(
    problems[0] ?? `None of the connected DNS providers has the domain of ${name.replace('*.', '')}`
  )
}

const addressRecord = (name: string, ip: string, direct: boolean): Want => ({
  key: 'a',
  type: 'A',
  name,
  value: ip,
  required: true,
  why: direct ? 'Lets others find the mail server.' : 'Sends visitors to your server.',
  direct,
})

/** What a name needs. Only names that RootAdmin uses have an answer. */
async function targetOf(name: string): Promise<Target> {
  const wants: Want[] = []
  const out: Target = { wants, host: '', ip: null, dkim: null }
  const mailDomain = await MailDomain.findBy('name', name)
  if (mailDomain) {
    const mail = await MailServer.findOrFail(mailDomain.mailServerId)
    out.host = mail.hostname
    out.ip = await publicAddress(mail, await Server.findOrFail(mail.serverId))
    out.dkim = mailDomain.dkim
    wants.push(...dnsRecords(name, mail.hostname, mailDomain.dkim))
  }
  const mail = await MailServer.findBy('hostname', name)
  const site = await Domain.findBy('hostname', name)
  const previews = name.startsWith('*.')
    ? await Project.query().where('preview_domain', name.slice(2)).first()
    : null
  const serverId = mail?.serverId ?? site?.serverId ?? previews?.serverId
  if (serverId) {
    const server = await Server.findOrFail(serverId)
    const ip = mail ? await publicAddress(mail, server) : await serverAddress(server)
    if (!ip) throw new Error(`The public IPv4 address of ${server.name} is not known`)
    wants.push(addressRecord(name, ip, Boolean(mail)))
  }
  if (!wants.length) throw new Error(`${name} is not a site, mail domain or mail server here`)
  return out
}

/** Compare one wanted record with what the provider has at its name. */
export async function judge(want: Want, there: Rec[], t: Omit<Target, 'wants'>): Promise<Step> {
  const step = { ...want, next: want.value, remove: [] as Rec[] }
  const same = there.filter((r) => r.type === want.type)
  const cname = there.find((r) => r.type === 'CNAME')
  const wrong = (found: string[], remove: Rec[], note?: string, next = want.value): Step =>
    remove.some((r) => r.locked)
      ? {
          ...step,
          state: 'blocked',
          found,
          note: 'A feature of the DNS provider made this record. Change it there.',
        }
      : { ...step, state: 'wrong', found, remove, next, ...(note ? { note } : {}) }

  if (want.type === 'A') {
    if (cname) {
      // Fine when it ends at this server; only public DNS can tell.
      const at = await look(mailDns.resolver().resolve4(want.name))
      if (at?.includes(want.value) && !want.direct) {
        return { ...step, state: 'ok', found: [cname.value] }
      }
      return wrong([`CNAME ${cname.value}`], [cname], 'The name follows another name now.')
    }
    const found = same.map((r) => (r.proxied ? `${r.value} (proxied)` : r.value))
    const v6 = there.some((r) => r.type === 'AAAA')
      ? 'There is an IPv6 address (AAAA) too. Make sure that it belongs to this server.'
      : undefined
    if (!same.length) return { ...step, state: 'missing', found, note: v6 }
    const hit = same.find((r) => r.value === want.value)
    if (hit && (!want.direct || !hit.proxied)) return { ...step, state: 'ok', found, note: v6 }
    if (hit) return wrong(found, [hit], 'Mail cannot pass the proxy. This turns it off here.')
    // A site keeps the proxy it had.
    const proxied = !want.direct && same.some((r) => r.proxied)
    return { ...wrong(found, same), ...(proxied ? { proxied } : {}) }
  }

  if (cname) {
    return {
      ...step,
      state: 'blocked',
      found: [`CNAME ${cname.value}`],
      note: 'A CNAME is at this name, and no other record can be next to it.',
    }
  }
  const values = same.map((r) => r.value)
  const mine = (test: RegExp) => same.filter((r) => test.test(r.value))
  switch (want.key) {
    case 'mx': {
      const list = values.map((v) => ({
        priority: Number(v.split(' ')[0]),
        exchange: v.split(' ')[1] ?? '',
      }))
      const c = checkMx(list, t.host)
      if (c.state === 'wrong') return wrong(c.found, same, c.note)
      return { ...step, state: c.state as StepState, found: c.found, note: c.note }
    }
    case 'spf': {
      const c = checkSpf(values, t.host, t.ip)
      const spf = mine(/^v=spf1(\s|$)/i)
      if (c.state === 'wrong' && spf.length === 1) {
        const next = spf[0].value.replace(/^v=spf1/i, 'v=spf1 mx')
        return wrong(c.found, spf, 'Adds this server and keeps the rest.', next)
      }
      if (c.state === 'wrong') return { ...step, state: 'blocked', found: c.found, note: c.note }
      return { ...step, state: c.state as StepState, found: c.found }
    }
    case 'dkim': {
      const c = checkDkim(values, t.dkim)
      if (c.state === 'wrong') return wrong(c.found, mine(/p=/), c.note)
      return { ...step, state: c.state as StepState, found: c.found }
    }
    case 'dmarc': {
      const c = checkDmarc(values)
      if (c.state === 'wrong') return { ...step, state: 'blocked', found: c.found, note: c.note }
      return { ...step, state: c.state as StepState, found: c.found }
    }
    default: {
      const list = values.map((v) => ({
        port: Number(v.split(' ')[2]),
        name: v.split(' ')[3] ?? '',
      }))
      const c = checkSrv(list, t.host, Number(want.value.split(' ')[2]))
      if (c.state === 'wrong') return wrong(values, same)
      return { ...step, state: c.state as StepState, found: c.found }
    }
  }
}

/** Every record a name needs, next to what the provider has. */
async function compare(name: string) {
  const target = await targetOf(name)
  const place = await findPlace(name)
  const dns = openProvider(place.row)
  const at = new Map<string, Rec[]>()
  for (const n of new Set(target.wants.map((w) => w.name))) {
    at.set(n, await dns.records(place.zone, n))
  }
  const steps: Step[] = []
  for (const w of target.wants) steps.push(await judge(w, at.get(w.name)!, target))
  return { place, dns, steps }
}

function present({ row, zone }: Place, steps: Step[]) {
  return {
    provider: labelOf(row.provider),
    connection: row.name,
    zone: zone.name,
    note: zone.active
      ? null
      : `${labelOf(row.provider)} says ${zone.name} does not use its name servers yet. Records there have no effect until it does.`,
    records: steps.map((s) => ({
      record: s.key,
      type: s.type,
      name: s.name,
      state: s.state,
      found: s.found,
      value: s.next,
      note: s.note ?? null,
    })),
  }
}

export async function checkRecords(name: string) {
  const { place, steps } = await compare(name)
  return present(place, steps)
}

/** Note that records were added, so the scheduler looks for them in DNS. */
async function remember(name: string) {
  const at = DateTime.now()
  const mail = await MailDomain.findBy('name', name)
  if (mail) {
    mail.dnsAddedAt = at
    await mail.save()
  }
  const site = await Domain.findBy('hostname', name)
  if (site) {
    site.dns = JSON.stringify({ ...JSON.parse(site.dns ?? '{}'), addedAt: at.toISO() })
    await site.save()
  }
}

/** Add what is missing. What is there with another value stays, and is reported. */
export async function addRecords(name: string) {
  const { place, dns, steps } = await compare(name)
  const added: string[] = []
  const failed: string[] = []
  for (const s of steps) {
    if (s.state !== 'missing') continue
    try {
      await dns.change(place.zone, [], s)
      added.push(`${s.type} ${s.name}`)
      s.state = 'ok'
      s.found = [s.next]
    } catch (error) {
      failed.push(`${s.type} ${s.name}: ${(error as Error).message}`)
    }
  }
  if (added.length) await remember(name)
  if (failed.length) {
    const done = added.length ? ` Added: ${added.join(', ')}.` : ''
    throw new Error(`Not every record could be added. ${failed.join('; ')}.${done}`)
  }
  return {
    ...present(place, steps),
    added,
    // Different on purpose or by mistake: a person has to say.
    left: steps.filter((s) => s.state !== 'ok').map((s) => s.key),
  }
}

/** Change one record that is there with another value. */
export async function replaceRecord(name: string, key: string) {
  const { place, dns, steps } = await compare(name)
  const s = steps.find((x) => x.key === key)
  if (!s) {
    throw new Error(`${name} has no record "${key}"; it has ${steps.map((x) => x.key).join(', ')}`)
  }
  if (s.state === 'blocked') throw new Error(`${s.note} (${s.found.join(' | ')})`)
  if (s.state !== 'ok') {
    await dns.change(place.zone, s.remove, { ...s, value: s.next })
    await remember(name)
  }
  return {
    provider: labelOf(place.row.provider),
    record: `${s.type} ${s.name}`,
    changed: s.state !== 'ok',
    // Enough to put it back by hand.
    before: s.found,
    after: s.state === 'ok' ? s.found : [s.next],
  }
}

/**
 * Something new needs records. When a connection that may act by itself has
 * the domain, ask for them as an operation of their own, so it shows in the
 * audit trail and its failure does not touch the work that led to it.
 */
export async function wantRecords(...names: string[]): Promise<string | null> {
  try {
    const rows = await Connection.query().where('auto', true)
    let provider: string | null = null
    for (const name of names) {
      const place = placeOf(rows, name)
      if (!place) continue
      provider = labelOf(place.row.provider)
      await engine.request(
        'dns.records.add',
        { domain: name },
        { ...systemActor, name: 'Automatic DNS' }
      )
    }
    return provider && `The missing records are being added at ${provider}.`
  } catch (error) {
    logger.error({ err: error }, 'could not ask for DNS records')
    return null
  }
}

/** For pages: who could add records for this name, without asking anyone. */
export function providerOf(rows: Connection[], name: string) {
  const place = placeOf(rows, name)
  return place && labelOf(place.row.provider)
}
export async function helperFor(name: string) {
  const rows = await Connection.query()
  return { provider: providerOf(rows, name), connected: rows.length > 0 }
}

/** Minutes after records were added at which to look for them. */
const LOOK_AT = new Set([1, 2, 4, 8, 15, 30, 60, 120, 240, 480, 960, 1440])
export const timeToLook = (added: DateTime, now: DateTime) =>
  LOOK_AT.has(Math.round(now.diff(added, 'minutes').minutes))
