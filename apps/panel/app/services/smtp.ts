import net from 'node:net'
import tls from 'node:tls'
import { randomUUID } from 'node:crypto'
import env from '#start/env'

/**
 * A minimal SMTP client for alert emails (M11), so the panel needs no mail
 * library. It speaks just enough of RFC 5321: EHLO, STARTTLS (or implicit
 * TLS on port 465), AUTH PLAIN or LOGIN, one recipient, and a plain-text
 * body sent as base64. TLS certificates are always verified. Plain
 * connections are refused unless SMTP_ALLOW_PLAIN is set, for a relay on
 * the same host.
 */

export type SmtpConfig = {
  host: string
  port: number
  user?: string
  password?: string
  from: string
  allowPlain: boolean
}

export function smtpConfig(): SmtpConfig | null {
  const host = env.get('SMTP_HOST')
  const from = env.get('SMTP_FROM')
  if (!host || !from) return null
  return {
    host,
    port: env.get('SMTP_PORT') ?? 587,
    user: env.get('SMTP_USER') || undefined,
    password: env.get('SMTP_PASSWORD') || undefined,
    from,
    allowPlain: !!env.get('SMTP_ALLOW_PLAIN'),
  }
}

const EMAIL = /^[^\s@<>()[\]\\,;:"]{1,64}@[a-zA-Z0-9.-]{1,253}\.[a-zA-Z]{2,63}$/
export const isEmail = (v: string) => v.length <= 254 && EMAIL.test(v)

/** Header text with line breaks removed, encoded when it is not plain ASCII. */
function headerText(v: string) {
  const clean = v.replace(/[\r\n]+/g, ' ').slice(0, 300)

  return /^[\x20-\x7e]*$/.test(clean)
    ? clean
    : `=?UTF-8?B?${Buffer.from(clean, 'utf8').toString('base64')}?=`
}

/** The full message: headers and a base64 body, so no line needs dot-stuffing. */
export function buildMessage(from: string, to: string, subject: string, text: string) {
  const domain = from.split('@')[1]
  const body = Buffer.from(text, 'utf8')
    .toString('base64')
    .replace(/.{1,76}/g, '$&\r\n')
  return [
    `From: RootAdmin <${from}>`,
    `To: <${to}>`,
    `Subject: ${headerText(subject)}`,
    `Date: ${new Date().toUTCString()}`,
    `Message-ID: <${randomUUID()}@${domain}>`,
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=utf-8',
    'Content-Transfer-Encoding: base64',
    'Auto-Submitted: auto-generated',
    '',
    body,
  ].join('\r\n')
}

/** Reads SMTP replies (one or more "code-text" lines ending in "code text"). */
class Replies {
  private buf = ''
  private waiting: ((r: { code: number; text: string } | Error) => void) | null = null
  private lines: string[] = []
  private failure: Error | null = null

  attach(socket: net.Socket) {
    // No setEncoding: the raw socket may later be handed to TLS for STARTTLS.
    socket.on('data', (chunk: Buffer) => {
      this.buf += chunk.toString('utf8')
      if (this.buf.length > 64 * 1024) return this.fail(new Error('SMTP reply too long'))
      let i: number
      while ((i = this.buf.indexOf('\n')) >= 0) {
        const line = this.buf.slice(0, i).replace(/\r$/, '')
        this.buf = this.buf.slice(i + 1)
        this.lines.push(line)
        if (/^\d{3} /.test(line) || /^\d{3}$/.test(line)) {
          const reply = { code: Number(line.slice(0, 3)), text: this.lines.join('\n') }
          this.lines = []
          const w = this.waiting
          this.waiting = null
          w?.(reply)
        }
      }
    })
    socket.on('error', (e) => this.fail(e))
    socket.on('close', () => this.fail(new Error('SMTP connection closed')))
  }

  private fail(e: Error) {
    this.failure ??= e
    const w = this.waiting
    this.waiting = null
    w?.(e)
  }

  next(): Promise<{ code: number; text: string }> {
    if (this.failure) return Promise.reject(this.failure)
    return new Promise((resolve, reject) => {
      this.waiting = (r) => (r instanceof Error ? reject(r) : resolve(r))
    })
  }

  reset() {
    this.buf = ''
    this.lines = []
  }
}

/** Send one plain-text email. Throws with the server's reply when it is refused. */
export async function sendMail(
  config: SmtpConfig,
  to: string,
  subject: string,
  text: string,
  timeoutMs = 20_000
) {
  if (!isEmail(to) || !isEmail(config.from)) throw new Error('Invalid email address')
  const implicitTls = config.port === 465
  let socket: net.Socket = implicitTls
    ? tls.connect({ host: config.host, port: config.port, servername: config.host })
    : net.connect({ host: config.host, port: config.port })
  let secure = implicitTls
  let replies = new Replies()
  replies.attach(socket)
  const timer = setTimeout(() => socket.destroy(new Error('SMTP timed out')), timeoutMs)

  const expect = async (codes: number[]) => {
    const r = await replies.next()
    if (!codes.includes(r.code)) throw new Error(`SMTP ${r.text.slice(0, 200)}`)
    return r
  }
  const cmd = (line: string, codes: number[]) => {
    socket.write(`${line}\r\n`)
    return expect(codes)
  }

  try {
    await expect([220])
    let ehlo = await cmd('EHLO rootadmin', [250])
    if (!secure) {
      if (/^250[ -]STARTTLS/im.test(ehlo.text)) {
        await cmd('STARTTLS', [220])
        socket.removeAllListeners('data')
        socket.removeAllListeners('close')
        socket.removeAllListeners('error')
        const upgraded = tls.connect({ socket, servername: config.host })
        await new Promise<void>((resolve, reject) => {
          upgraded.once('secureConnect', resolve)
          upgraded.once('error', reject)
        })
        socket = upgraded
        secure = true
        replies = new Replies()
        replies.attach(socket)
        ehlo = await cmd('EHLO rootadmin', [250])
      } else if (!config.allowPlain) {
        throw new Error(
          'The SMTP server does not offer TLS (set SMTP_ALLOW_PLAIN for a local relay)'
        )
      }
    }
    if (config.user && config.password) {
      if (/^250[ -]AUTH\b.*\bPLAIN\b/im.test(ehlo.text)) {
        const token = Buffer.from(`\0${config.user}\0${config.password}`).toString('base64')
        await cmd(`AUTH PLAIN ${token}`, [235])
      } else {
        await cmd('AUTH LOGIN', [334])
        await cmd(Buffer.from(config.user).toString('base64'), [334])
        await cmd(Buffer.from(config.password).toString('base64'), [235])
      }
    }
    await cmd(`MAIL FROM:<${config.from}>`, [250])
    await cmd(`RCPT TO:<${to}>`, [250, 251])
    await cmd('DATA', [354])
    replies.reset()
    await cmd(`${buildMessage(config.from, to, subject, text)}\r\n.`, [250])
    socket.write('QUIT\r\n')
  } finally {
    clearTimeout(timer)
    socket.end()
  }
}
