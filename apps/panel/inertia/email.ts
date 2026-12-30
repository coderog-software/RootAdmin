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
export function serverChecks(host: string, c: ServerChecks): Row[] {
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
      ...(e.port25 === 'open'
        ? { text: 'Open', tone: 'success' as const }
        : { text: 'Blocked', tone: 'critical' as const }),
      detail:
        e.port25 === 'open'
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
