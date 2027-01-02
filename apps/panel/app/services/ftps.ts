import net from 'node:net'
import tls from 'node:tls'
import { createHash } from 'node:crypto'
import type { Writable } from 'node:stream'
import { publicAddress } from '#services/safe_http'

/**
 * A minimal explicit-FTPS client that downloads one file (M18, cPanel import
 * option B). No dependency: AUTH TLS on the control connection, PROT P so
 * the data connection is encrypted too (resuming the control's TLS session,
 * which ProFTPD requires), certificates checked against the host name. The
 * data connection always goes to the control connection's address, whatever
 * address the server names (no FTP bounce). Plain FTP is never used.
 */

export type FtpsOptions = {
  host: string
  port?: number
  user: string
  password: string
  /** Path of the file, relative to the FTP account's folder. */
  file: string
  maxBytes: number
  /** Tests only: a CA to trust, an address instead of DNS, and loopback allowed. */
  ca?: string
  address?: string
  privateOk?: boolean
  idleMs?: number
}

type Reply = { code: number; text: string }

class Control {
  #buf = ''
  #lines: string[] = []
  #waiters: ((line: string | null, err?: Error) => void)[] = []
  #closed: Error | null = null
  socket: net.Socket | tls.TLSSocket

  constructor(socket: net.Socket) {
    this.socket = socket
    this.#watch(socket)
  }

  #watch(socket: net.Socket | tls.TLSSocket) {
    socket.setEncoding('utf8')
    socket.on('data', (chunk: string) => {
      this.#buf += chunk
      if (this.#buf.length > 64 * 1024) {
        socket.destroy(new Error('The FTP server sent too much'))
        return
      }
      let i
      while ((i = this.#buf.indexOf('\n')) >= 0) {
        const line = this.#buf.slice(0, i).replace(/\r$/, '')
        this.#buf = this.#buf.slice(i + 1)
        const w = this.#waiters.shift()
        if (w) w(line)
        else this.#lines.push(line)
      }
    })
    const fail = (err?: Error) => {
      this.#closed = err ?? new Error('The FTP server closed the connection')
      for (const w of this.#waiters.splice(0)) w(null, this.#closed)
    }
    socket.on('error', fail)
    socket.on('close', () => fail())
  }

  /** After AUTH TLS: wrap the same connection. */
  async upgrade(opts: tls.ConnectionOptions) {
    const plain = this.socket as net.Socket
    plain.removeAllListeners('data')
    plain.removeAllListeners('close')
    plain.removeAllListeners('error')
    const secure = tls.connect({ ...opts, socket: plain })
    await new Promise<void>((resolve, reject) => {
      secure.once('secureConnect', resolve)
      secure.once('error', reject)
    })
    secure.removeAllListeners('error')
    this.socket = secure
    this.#watch(secure)
    return secure
  }

  #line(): Promise<string> {
    const queued = this.#lines.shift()
    if (queued !== undefined) return Promise.resolve(queued)
    if (this.#closed) return Promise.reject(this.#closed)
    return new Promise((resolve, reject) =>
      this.#waiters.push((line, err) => (line === null ? reject(err) : resolve(line)))
    )
  }

  async reply(): Promise<Reply> {
    const first = await this.#line()
    const m = /^(\d{3})([ -])(.*)$/.exec(first)
    if (!m) throw new Error('The FTP server sent a malformed reply')
    let text = m[3]
    if (m[2] === '-') {
      for (;;) {
        const line = await this.#line()
        if (line.startsWith(`${m[1]} `)) break
        text += `\n${line}`
      }
    }
    return { code: Number(m[1]), text }
  }

  async send(command: string, expect: number[], shown = command): Promise<Reply> {
    if (/[\r\n]/.test(command)) throw new Error('Bad FTP command')
    this.socket.write(`${command}\r\n`)
    const r = await this.reply()
    if (!expect.includes(r.code)) {
      throw new Error(`FTP ${shown.split(' ')[0]} failed: ${r.code} ${r.text.slice(0, 200)}`)
    }
    return r
  }
}

function connect(address: string, port: number, idleMs: number) {
  return new Promise<net.Socket>((resolve, reject) => {
    const s = net.connect({ host: address, port })
    s.setTimeout(idleMs, () => s.destroy(new Error('The FTP server stopped answering')))
    s.once('connect', () => {
      s.removeListener('error', reject)
      resolve(s)
    })
    s.once('error', reject)
  })
}

/** Downloads one file into `out`; answers its size and sha256. */
export async function downloadFtps(opts: FtpsOptions, out: Writable) {
  const idleMs = opts.idleMs ?? 120_000
  const address = opts.address ?? (await publicAddress(opts.host, opts.privateOk))
  const port = opts.port ?? 21
  const tlsOpts: tls.ConnectionOptions = {
    servername: net.isIP(opts.host) ? undefined : opts.host,
    minVersion: 'TLSv1.2',
    ...(opts.ca ? { ca: opts.ca, checkServerIdentity: () => undefined } : {}),
  }
  if (net.isIP(opts.host) && !opts.ca) throw new Error('Use the FTP host name, not an address')
  const ctlRaw = await connect(address, port, idleMs)
  const ctl = new Control(ctlRaw)
  try {
    const hello = await ctl.reply()
    if (hello.code !== 220) throw new Error(`The FTP server refused: ${hello.code}`)
    await ctl.send('AUTH TLS', [234])
    const secure = await ctl.upgrade(tlsOpts)
    let session: Buffer | undefined = secure.getSession()
    secure.on('session', (s: Buffer) => (session = s))
    await ctl.send('PBSZ 0', [200])
    await ctl.send('PROT P', [200])
    const user = await ctl.send(`USER ${opts.user}`, [230, 331])
    if (user.code === 331) await ctl.send(`PASS ${opts.password}`, [230], 'PASS')
    await ctl.send('TYPE I', [200])
    const size = await ctl.send(`SIZE ${opts.file}`, [213])
    const expected = Number(size.text.trim())
    if (!Number.isFinite(expected) || expected <= 0) throw new Error('The backup file is empty')
    if (expected > opts.maxBytes) throw new Error('The backup is larger than the import limit')

    let dataPort: number
    try {
      const r = await ctl.send('EPSV', [229])
      const m = /\(\|\|\|(\d{1,5})\|\)/.exec(r.text)
      if (!m) throw new Error('bad EPSV')
      dataPort = Number(m[1])
    } catch {
      const r = await ctl.send('PASV', [227])
      const m = /(\d+),(\d+),(\d+),(\d+),(\d+),(\d+)/.exec(r.text)
      if (!m) throw new Error('The FTP server sent a bad passive reply')
      dataPort = Number(m[5]) * 256 + Number(m[6])
    }
    if (dataPort < 1 || dataPort > 65535) throw new Error('Bad FTP data port')

    const raw = await connect(address, dataPort, idleMs)
    const data = tls.connect({ ...tlsOpts, socket: raw, session })
    const hash = createHash('sha256')
    let got = 0
    const transfer = new Promise<void>((resolve, reject) => {
      data.on('data', (chunk: Buffer) => {
        got += chunk.length
        if (got > expected) {
          data.destroy(new Error('The FTP server sent more than the file size'))
          return
        }
        hash.update(chunk)
        if (!out.write(chunk)) {
          data.pause()
          out.once('drain', () => data.resume())
        }
      })
      data.once('error', reject)
      data.once('end', resolve)
      data.once('close', () =>
        got === expected ? resolve() : reject(new Error('The download stopped early'))
      )
    })
    // The control connection is quiet while the file streams.
    ctlRaw.setTimeout(0)
    await ctl.send(`RETR ${opts.file}`, [125, 150])
    await transfer
    ctlRaw.setTimeout(idleMs)
    data.destroy()
    const done = await ctl.reply()
    if (done.code !== 226 && done.code !== 250) {
      throw new Error(`FTP transfer failed: ${done.code} ${done.text.slice(0, 200)}`)
    }
    if (got !== expected) throw new Error('The download is incomplete')
    await new Promise<void>((resolve, reject) =>
      out.end((err?: Error | null) => (err ? reject(err) : resolve()))
    )
    ctl.socket.write('QUIT\r\n')
    return { size: got, sha256: hash.digest('hex') }
  } finally {
    ctl.socket.destroy()
  }
}
