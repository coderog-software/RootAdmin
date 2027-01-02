import { Resolver } from 'node:dns/promises'
import { isIP } from 'node:net'
import env from '#start/env'
import type MailServer from '#models/mail_server'
import type Server from '#models/server'

/**
 * DNS for mail (M21): the records a domain needs, and whether they are there.
 * The panel reads DNS here. People add the records at their DNS provider, or
 * dns.ts does it for them.
 */

/** Replaceable in tests. */
export const mailDns = {
  resolver: () =>
    new Resolver({ timeout: 3000, tries: 2 }) as Pick<
      Resolver,
      'resolve4' | 'resolveMx' | 'resolveTxt' | 'resolveSrv' | 'reverse'
    >,
}

export const DKIM_SELECTOR = 'rootadmin'

export type CheckState = 'ok' | 'missing' | 'wrong' | 'unknown'
export type DnsRecord = {
  key: 'mx' | 'spf' | 'dkim' | 'dmarc' | 'imaps' | 'submissions'
  type: 'MX' | 'TXT' | 'SRV'
  name: string
  value: string
  /** Mail does not work well without it. */
  required: boolean
  why: string
}
export type RecordCheck = { state: CheckState; found: string[]; note?: string }

/** Every record of a mail domain, ready to copy. */
export function dnsRecords(domain: string, host: string, dkim: string | null): DnsRecord[] {
  return [
    {
      key: 'mx',
      type: 'MX',
      name: domain,
      value: `10 ${host}`,
      required: true,
      why: 'Sends mail for this domain to your server.',
    },
    {
      key: 'spf',
      type: 'TXT',
      name: domain,
      value: 'v=spf1 mx ~all',
      required: true,
      why: 'Says your server may send mail for this domain.',
    },
    ...(dkim
      ? [
          {
            key: 'dkim',
            type: 'TXT',
            name: `${DKIM_SELECTOR}._domainkey.${domain}`,
            value: `v=DKIM1; k=rsa; p=${dkim}`,
            required: true,
            why: 'Lets others check the signature on every message you send.',
          } as const,
        ]
      : []),
    {
      key: 'dmarc',
      type: 'TXT',
      name: `_dmarc.${domain}`,
      value: 'v=DMARC1; p=quarantine',
      required: true,
      why: 'Tells others to distrust mail that only pretends to be from you.',
    },
    {
      key: 'imaps',
      type: 'SRV',
      name: `_imaps._tcp.${domain}`,
      value: `0 1 993 ${host}`,
      required: false,
      why: 'Helps some mail apps find the settings.',
    },
    {
      key: 'submissions',
      type: 'SRV',
      name: `_submissions._tcp.${domain}`,
      value: `0 1 465 ${host}`,
      required: false,
      why: 'Helps some mail apps find the settings.',
    },
  ]
}

const NOT_THERE = ['ENOTFOUND', 'ENODATA', 'NXDOMAIN']

/** A lookup's answer, an empty list when there is none, or null when DNS failed. */
export async function look<T>(p: Promise<T[]>): Promise<T[] | null> {
  try {
    return await p
  } catch (error) {
    return NOT_THERE.includes((error as NodeJS.ErrnoException).code ?? '') ? [] : null
  }
}
const name = (h: string) => h.toLowerCase().replace(/\.$/, '')
const unknown: RecordCheck = {
  state: 'unknown',
  found: [],
  note: 'DNS did not answer. Try again later.',
}

export function checkMx(
  list: { exchange: string; priority: number }[] | null,
  host: string
): RecordCheck {
  if (!list) return unknown
  const found = [...list]
    .sort((a, b) => a.priority - b.priority)
    .map((m) => `${m.priority} ${name(m.exchange)}`)
  if (!list.length) return { state: 'missing', found }
  const ours = list.some((m) => name(m.exchange) === host)
  if (!ours) return { state: 'wrong', found, note: 'Mail still goes to another server.' }
  return list.length > 1
    ? { state: 'ok', found, note: 'Other servers also get mail for this domain.' }
    : { state: 'ok', found }
}

export function checkSpf(txt: string[] | null, host: string, ip: string | null): RecordCheck {
  if (!txt) return unknown
  const found = txt.filter((t) => /^v=spf1(\s|$)/i.test(t))
  if (!found.length) return { state: 'missing', found }
  if (found.length > 1) {
    return { state: 'wrong', found, note: 'There must be only one SPF record. Merge them.' }
  }
  const terms = found[0].toLowerCase().split(/\s+/).slice(1)
  const allowed = terms.some(
    (t) =>
      ['mx', '+mx', `a:${host}`, `+a:${host}`].includes(t) ||
      (ip !== null && [`ip4:${ip}`, `+ip4:${ip}`, `ip4:${ip}/32`].includes(t))
  )
  return allowed
    ? { state: 'ok', found }
    : { state: 'wrong', found, note: 'Add "mx" to this record, right after v=spf1.' }
}

export function checkDkim(txt: string[] | null, dkim: string | null): RecordCheck {
  if (!txt) return unknown
  const found = txt.filter((t) => /p=/.test(t))
  if (!found.length || !dkim) return { state: 'missing', found }
  return found.some((t) => t.replace(/\s+/g, '').includes(`p=${dkim}`))
    ? { state: 'ok', found }
    : { state: 'wrong', found, note: 'The key is not the one of this server.' }
}

export function checkDmarc(txt: string[] | null): RecordCheck {
  if (!txt) return unknown
  const found = txt.filter((t) => /^v=DMARC1(\s*;|$)/i.test(t))
  if (!found.length) return { state: 'missing', found }
  return found.length === 1
    ? { state: 'ok', found }
    : { state: 'wrong', found, note: 'There must be only one DMARC record.' }
}

export function checkSrv(
  list: { name: string; port: number }[] | null,
  host: string,
  port: number
) {
  if (!list) return unknown
  const found = list.map((s) => `${s.port} ${name(s.name)}`)
  if (!list.length) return { state: 'missing', found } as RecordCheck
  const ok = list.some((s) => name(s.name) === host && s.port === port)
  return { state: ok ? 'ok' : 'wrong', found } as RecordCheck
}

export type DomainChecks = Record<DnsRecord['key'], RecordCheck> & { checkedAt: string }

export async function checkDomainDns(
  domain: string,
  host: string,
  ip: string | null,
  dkim: string | null
): Promise<DomainChecks> {
  const dns = mailDns.resolver()
  const txt = async (n: string) => {
    const list = await look(dns.resolveTxt(n))
    return list?.map((parts) => parts.join('')) ?? null
  }
  const [mx, root, key, dmarc, imaps, submissions] = await Promise.all([
    look(dns.resolveMx(domain)),
    txt(domain),
    txt(`${DKIM_SELECTOR}._domainkey.${domain}`),
    txt(`_dmarc.${domain}`),
    look(dns.resolveSrv(`_imaps._tcp.${domain}`)),
    look(dns.resolveSrv(`_submissions._tcp.${domain}`)),
  ])
  return {
    mx: checkMx(mx, host),
    spf: checkSpf(root, host, ip),
    dkim: checkDkim(key, dkim),
    dmarc: checkDmarc(dmarc),
    imaps: checkSrv(imaps, host, 993),
    submissions: checkSrv(submissions, host, 465),
    checkedAt: new Date().toISOString(),
  }
}

const isPublic4 = (ip: string) => {
  if (isIP(ip) !== 4) return false
  const [a, b] = ip.split('.').map(Number)
  return !(
    a === 0 ||
    a === 10 ||
    a === 127 ||
    a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168)
  )
}

/**
 * The server's public IPv4 address: what an admin set, else where the agent
 * connects from. The panel's own server connects over loopback, so there it is
 * the address of the panel's name.
 */
export async function publicAddress(mail: MailServer, server: Server): Promise<string | null> {
  return mail.address ?? serverAddress(server)
}

export async function serverAddress(server: Server): Promise<string | null> {
  const ip = server.remoteIp?.replace(/^::ffff:/, '') ?? ''
  if (isPublic4(ip)) return ip
  if (!ip.startsWith('127.') && ip !== '::1') return null
  const host = new URL(env.get('APP_URL')).hostname
  if (isIP(host)) return isPublic4(host) ? host : null
  const list = await look(mailDns.resolver().resolve4(host))
  return list?.find(isPublic4) ?? null
}

export type HostChecks = {
  address: string | null
  /** The mail server's name points at the server. */
  a: RecordCheck
  /** The address points back at the name. Set at the hosting provider. */
  ptr: RecordCheck
  /** Whether a well-known blocklist has the address. */
  blocklist: { state: 'ok' | 'listed' | 'unknown' }
}

export async function checkHostDns(host: string, ip: string | null): Promise<HostChecks> {
  const dns = mailDns.resolver()
  const reversed = ip?.split('.').reverse().join('.')
  const [a, ptr, listed] = await Promise.all([
    look(dns.resolve4(host)),
    ip ? look(dns.reverse(ip)) : null,
    ip ? look(dns.resolve4(`${reversed}.zen.spamhaus.org`)) : null,
  ])
  const back = ptr?.map(name) ?? []
  return {
    address: ip,
    a: !a
      ? unknown
      : !a.length
        ? { state: 'missing', found: [] }
        : !ip
          ? { state: 'unknown', found: a, note: 'The public address of this server is not known.' }
          : { state: a.includes(ip) ? 'ok' : 'wrong', found: a },
    ptr: !ptr
      ? { ...unknown, ...(ip ? {} : { note: 'The public address of this server is not known.' }) }
      : { state: back.includes(host) ? 'ok' : back.length ? 'wrong' : 'missing', found: back },
    // 127.0.0.x is a listing; 127.255.255.x means the list refused to answer
    // this resolver, which says nothing about the address.
    blocklist: {
      state: !listed
        ? 'unknown'
        : listed.some((r) => r.startsWith('127.0.0.'))
          ? 'listed'
          : listed.length
            ? 'unknown'
            : 'ok',
    },
  }
}
