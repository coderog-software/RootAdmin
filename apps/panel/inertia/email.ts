/** Shapes and words for the Email pages (M21). Mirrors app/services/mail.ts. */
type Tone = 'success' | 'warning' | 'critical' | 'attention' | undefined
export type RecordCheck = {
  state: 'ok' | 'missing' | 'wrong' | 'unknown'
  found: string[]
  note?: string
}
export type ServerChecks = {
  engine: {
    installed: boolean
    running: boolean
    version?: string
    queued: number
    port25?: 'open' | 'blocked'
    certificate?: 'ok' | 'none'
    notAfter?: string
  } | null
  dns: {
    address: string | null
    a: RecordCheck
    ptr: RecordCheck
    blocklist: { state: 'ok' | 'listed' | 'unknown' }
  }
  checkedAt: string
}

export type MailSettings = {
  webmail: boolean
  mailboxHour: number
  domainHour: number
  pause: boolean
  allow: string[]
  block: string[]
  relay: { host: string; port: number; username: string | null } | null
}
export type MailQueue = {
  total: number
  messages: {
    id: string
    from: string
    created: string
    next: string
    size: number
    to: { address: string; status: string; tries: number; detail?: string }[]
    more: number
  }[]
  failures: { at: string; from: string; to: string; detail: string }[]
  checkedAt: string
}
export type Pause = { reason: 'limit' | 'bounces'; sent: number; failed: number; at: string }

export const pauseReason = (p: Pause) =>
  p.reason === 'limit'
    ? `It sent to ${p.sent} receivers within an hour.`
    : `It sent to ${p.sent} receivers within an hour, and ${p.failed} of them refused it.`

export function receiverState(status: string): { text: string; tone: Tone } {
  if (status === 'delivered') return { text: 'Delivered', tone: 'success' }
  if (status === 'failed') return { text: 'Refused', tone: 'critical' }
  if (status === 'retrying') return { text: 'Tries again', tone: 'warning' }
  return { text: 'Waiting', tone: undefined }
}

/** What another mail server's answer means, first match wins. */
const answers: [RegExp, string][] = [
  [
    /5\.7\.2[0-9]|spf|dkim|dmarc|unauthenticated/i,
    'The receiver could not verify the sender. Check the SPF, DKIM and DMARC records of the domain.',
  ],
  [
    /reverse dns|\bptr\b|rdns/i,
    'The receiver wants reverse DNS for this server. Set it at your hosting provider.',
  ],
  [
    /5\.1\.[0-9]+|user unknown|unknown user|no such (user|recipient)|does not exist|user not found/i,
    'This address does not exist. Look for a typing mistake.',
  ],
  [/[45]\.2\.2|over ?quota|mailbox (is )?full/i, 'The mailbox of the receiver is full.'],
  [/5\.2\.3|5\.3\.4|too (large|big)|size limit/i, 'The message is too large for the receiver.'],
  [
    /gr[ea]ylist|\b4[0-9]{2} 4\.7\.[0-9]+|try again later|try later/i,
    'The receiver asks to try later. That is common, and happens by itself.',
  ],
  [
    /spam|block(ed|list)|blacklist|reputation|spamhaus|5\.7\.[0-9]+/i,
    'The receiver took it for spam, or distrusts the address of this server. Check whether it is on a blocklist.',
  ],
  [/rate|too many/i, 'The receiver gets too much at once from here. It is tried again by itself.'],
  [
    /nxdomain|dns|no mx|record not found/i,
    'The domain does not exist or takes no mail. Look for a typing mistake.',
  ],
  [
    /timed? ?out|refused|unreachable|connection/i,
    'The mail server of the receiver did not answer. If this happens for every receiver, outgoing port 25 is closed.',
  ],
  [/tls|certificate/i, 'No safe connection to the receiver could be made.'],
]
export const explain = (detail: string) =>
  answers.find(([re]) => re.test(detail))?.[1] ?? 'The receiver gave this reason:'

export function domainStatus(status: string): { text: string; tone: Tone } {
  if (status === 'active') return { text: 'On', tone: 'success' }
  if (status === 'disabled') return { text: 'Off', tone: undefined }
  return { text: 'Waiting for DNS', tone: 'attention' }
}

export function recordState(c: RecordCheck | null): { text: string; tone: Tone } {
  switch (c?.state) {
    case 'ok':
      return { text: 'Correct', tone: 'success' }
    case 'missing':
      return { text: 'Missing', tone: 'warning' }
    case 'wrong':
      return { text: 'Different', tone: 'critical' }
  }
  return { text: 'Not known', tone: undefined }
}

type Row = { label: string; text: string; tone: Tone; detail: string }

/** The checks of a mail server as rows, each with what to do about it. */
export function serverChecks(host: string, c: ServerChecks, relay?: string | null): Row[] {
  const { a, ptr, blocklist, address } = c.dns
  const rows: Row[] = [
    {
      label: 'DNS name',
      ...recordState(a),
      detail:
        a.state === 'ok'
          ? `${host} points at ${address}`
          : (a.note ??
            `Add an A record for ${host} with ${address ?? 'the address of this server'}${a.found.length ? `, now ${a.found.join(', ')}` : ''}`),
    },
    {
      label: 'Reverse DNS',
      ...recordState(ptr),
      detail:
        ptr.state === 'ok'
          ? `${address} points back at ${host}`
          : (ptr.note ??
            `At your hosting provider, set the reverse DNS (PTR) of ${address} to ${host}. Many receivers refuse mail without it.`),
    },
  ]
  if (!c.engine?.running) return rows
  const e = c.engine
  rows.push(
    {
      label: 'Certificate',
      ...(e.certificate === 'ok'
        ? { text: 'Valid', tone: 'success' as const }
        : { text: 'Waiting', tone: 'warning' as const }),
      detail:
        e.certificate === 'ok'
          ? `Until ${new Date(e.notAfter!).toLocaleDateString()}, renewed automatically`
          : 'Arrives within minutes once the DNS name is right. Until then mail apps show a warning.',
    },
    {
      label: 'Sending',
      ...(relay
        ? { text: 'Through a service', tone: undefined }
        : e.port25 === 'open'
          ? { text: 'Open', tone: 'success' as const }
          : { text: 'Blocked', tone: 'critical' as const }),
      detail: relay
        ? `Outgoing mail goes through ${relay}`
        : e.port25 === 'open'
          ? 'This server can reach other mail servers'
          : 'Outgoing port 25 is closed, so mail to others is not delivered. Ask your hosting provider to open it.',
    },
    {
      label: 'Blocklist',
      ...(blocklist.state === 'ok'
        ? { text: 'Not listed', tone: 'success' as const }
        : blocklist.state === 'listed'
          ? { text: 'Listed', tone: 'critical' as const }
          : { text: 'Not known', tone: undefined }),
      detail:
        blocklist.state === 'listed'
          ? `${address} is on the Spamhaus list. Look it up on check.spamhaus.org to see why.`
          : 'Spamhaus',
    },
    {
      label: 'Queue',
      text: String(e.queued),
      tone: undefined,
      detail: 'Messages waiting to be delivered',
    }
  )
  return rows
}

/** A password people can type: 20 letters and digits without look-alikes. */
export function randomPassword() {
  const set = 'abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789'
  let out = ''
  while (out.length < 20) {
    const [n] = crypto.getRandomValues(new Uint8Array(1))
    if (n < set.length * 4) out += set[n % set.length]
  }
  return out
}
