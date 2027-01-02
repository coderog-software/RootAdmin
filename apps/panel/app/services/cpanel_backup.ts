import { createReadStream } from 'node:fs'
import { createGunzip } from 'node:zlib'
import type { Readable } from 'node:stream'

/**
 * Reading a cPanel full backup (M18) without unpacking it: a small tar
 * reader walks the gzip stream once and keeps only the few small files that
 * describe the account (userdata, sds2, addons) and wp-config.php files.
 * Everything else is skipped, so a backup of any size is read in one pass
 * with little memory. No dependency: tar is 512-byte headers and data.
 */

export type BackupSite = {
  domain: string
  /** Relative to the account's home folder, e.g. public_html or public_html/blog. */
  docRoot: string
  aliases: string[]
  wordpress: boolean
  /** WordPress's DB_NAME, when its wp-config.php names one. */
  dbName: string | null
}

export type BackupSummary = {
  user: string | null
  mainDomain: string | null
  sites: BackupSite[]
  databases: { dump: string; name: string; size: number }[]
}

type Entry = { name: string; type: string; size: number }

/** Small files kept in memory (anything bigger is skipped). */
const KEEP_MAX = 256 * 1024

const octal = (buf: Buffer, start: number, len: number) => {
  const s = buf
    .subarray(start, start + len)
    .toString('latin1')
    .replace(/\0.*$/s, '')
    .trim()
  return s ? Number.parseInt(s, 8) : 0
}
const text = (buf: Buffer, start: number, len: number) =>
  buf
    .subarray(start, start + len)
    .toString('utf8')
    .replace(/\0.*$/s, '')

/** Reads exactly n bytes from a stream iterator, keeping leftovers. */
class ByteReader {
  #it: AsyncIterator<Buffer>
  #buf: Buffer = Buffer.alloc(0)
  #done = false
  constructor(stream: Readable) {
    this.#it = stream[Symbol.asyncIterator]()
  }

  async #fill(n: number) {
    while (this.#buf.length < n && !this.#done) {
      const next = await this.#it.next()
      if (next.done) this.#done = true
      else this.#buf = this.#buf.length ? Buffer.concat([this.#buf, next.value]) : next.value
    }
  }

  async read(n: number): Promise<Buffer | null> {
    await this.#fill(n)
    if (this.#buf.length < n) return null
    const out = this.#buf.subarray(0, n)
    this.#buf = this.#buf.subarray(n)
    return out
  }

  async skip(n: number) {
    while (n > 0) {
      if (!this.#buf.length) {
        await this.#fill(1)
        if (!this.#buf.length) throw new Error('The backup ends early')
      }
      const take = Math.min(n, this.#buf.length)
      this.#buf = this.#buf.subarray(take)
      n -= take
    }
  }
}

function paxPath(data: Buffer) {
  // Records are "<len> key=value\n".
  let rest = data.toString('utf8')
  while (rest.length) {
    const m = /^(\d+) /.exec(rest)
    if (!m) break
    const len = Number(m[1])
    // A length that covers nothing would read the same record forever.
    if (len <= m[0].length) throw new Error('A file name in the backup is damaged')
    const record = rest.slice(m[0].length, len - 1)
    if (record.startsWith('path=')) return record.slice(5)
    rest = rest.slice(len)
  }
  return null
}

/** Walk a .tar.gz, calling keep() to decide which entries to read in full. */
export async function walkTarGz(
  file: string,
  keep: (e: Entry) => boolean,
  onEntry: (e: Entry, body: Buffer | null) => void
) {
  const reader = new ByteReader(createReadStream(file).pipe(createGunzip()))
  let longName: string | null = null
  for (;;) {
    const header = await reader.read(512)
    if (!header || header.every((b) => b === 0)) return
    const size = octal(header, 124, 12)
    if (!(size >= 0)) throw new Error('A file size in the backup is damaged')
    const type = String.fromCharCode(header[156] || 48)
    const padded = Math.ceil(size / 512) * 512
    if (type === 'L' || type === 'x') {
      const data = size <= KEEP_MAX ? await reader.read(size) : null
      if (!data) throw new Error('A file name in the backup is too long')
      await reader.skip(padded - size)
      longName = type === 'L' ? text(data, 0, size) : (paxPath(data) ?? longName)
      continue
    }
    if (type === 'g') {
      await reader.skip(padded)
      continue
    }
    const prefix = text(header, 345, 155)
    let name = longName ?? (prefix ? `${prefix}/${text(header, 0, 100)}` : text(header, 0, 100))
    longName = null
    name = name.replace(/^\.?\/+/, '')
    const entry = { name, type: type === '\0' ? '0' : type, size }
    if ((entry.type === '0' || entry.type === '7') && size <= KEEP_MAX && keep(entry)) {
      const body = await reader.read(size)
      if (!body) throw new Error('The backup ends early')
      await reader.skip(padded - size)
      onEntry(entry, body)
    } else {
      await reader.skip(padded)
      onEntry(entry, null)
    }
  }
}

/** The YAML in userdata files is simple: "key: value", lists and one-level maps. */
export function readUserdata(src: string) {
  const scalars: Record<string, string> = {}
  const lists: Record<string, string[]> = {}
  const maps: Record<string, Record<string, string>> = {}
  let current: string | null = null
  for (const raw of src.split('\n')) {
    const line = raw.replace(/\s+$/, '')
    if (!line || line.startsWith('#') || line === '---') continue
    const top = /^([A-Za-z_][\w-]*):\s*(.*)$/.exec(line)
    if (top) {
      current = top[1]
      const value = top[2].replace(/^['"]|['"]$/g, '')
      if (value && value !== '{}' && value !== '[]' && value !== '~') scalars[current] = value
      continue
    }
    if (!current) continue
    const item = /^\s+-\s+(.+)$/.exec(line)
    if (item) {
      ;(lists[current] ??= []).push(item[1].replace(/^['"]|['"]$/g, ''))
      continue
    }
    const pair = /^\s+([^:\s]+):\s*(.+)$/.exec(line)
    if (pair) (maps[current] ??= {})[pair[1]] = pair[2].replace(/^['"]|['"]$/g, '')
  }
  return { scalars, lists, maps }
}

const HOST = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/
const DOC_ROOT = /^[A-Za-z0-9._@+ -]+(\/[A-Za-z0-9._@+ -]+)*$/

/** /home/acme/public_html/blog -> public_html/blog */
export function relativeDocRoot(abs: string) {
  const m = /^\/home\d*\/[^/]+\/(.+?)\/*$/.exec(abs)
  if (!m) return null
  const rel = m[1]
  if (!DOC_ROOT.test(rel) || rel.split('/').some((s) => s === '..' || s === '.')) return null
  return rel
}

function wpDbName(src: string) {
  const m = /define\(\s*['"]DB_NAME['"]\s*,\s*['"]([^'"]+)['"]\s*\)/.exec(src)
  return m ? m[1] : null
}

/** What a cPanel backup holds: its sites (with document roots) and MySQL dumps. */
export async function summarize(file: string): Promise<BackupSummary> {
  const userdata = new Map<string, string>()
  const wpConfigs = new Map<string, string>()
  const dumps: { dump: string; name: string; size: number }[] = []
  let top: string | null = null
  let sds2 = ''
  let homedirSeen = false

  await walkTarGz(
    file,
    (e) => {
      const rel = e.name.slice(e.name.indexOf('/') + 1)
      return (
        /^userdata\/[^/]+$/.test(rel) || rel === 'sds2' || /^homedir\/.+\/wp-config\.php$/.test(rel)
      )
    },
    (e, body) => {
      const slash = e.name.indexOf('/')
      if (slash < 0) return
      top ??= e.name.slice(0, slash)
      const rel = e.name.slice(slash + 1)
      if (rel.startsWith('homedir/')) homedirSeen = true
      if (!body) {
        const dump = /^mysql\/([A-Za-z0-9_.-]{1,160})\.sql$/.exec(rel)
        if (dump && e.type === '0')
          dumps.push({ dump: `${dump[1]}.sql`, name: dump[1], size: e.size })
        return
      }
      const value = body.toString('utf8')
      if (rel === 'sds2') sds2 = value
      else if (rel.startsWith('userdata/')) userdata.set(rel.slice(9), value)
      else wpConfigs.set(rel.slice(8, -'/wp-config.php'.length), value)
    }
  )
  if (!top || !homedirSeen) {
    throw new Error('This is not a cPanel full backup (no homedir folder inside)')
  }

  const main = userdata.has('main') ? readUserdata(userdata.get('main')!) : null
  const mainDomain = main?.scalars.main_domain?.toLowerCase() ?? null
  const docRootOf = (domain: string, fallback: string | null) => {
    const data = userdata.get(domain)
    const abs = data ? readUserdata(data).scalars.documentroot : null
    return (abs && relativeDocRoot(abs)) ?? fallback
  }
  const aliasesOf = (domain: string) => {
    const data = userdata.get(domain)
    const alias = data ? (readUserdata(data).scalars.serveralias ?? '') : ''
    return alias
      .split(/\s+/)
      .map((a) => a.toLowerCase())
      .filter((a) => HOST.test(a) && a !== domain)
  }
  const sdsRoots = new Map<string, string>()
  for (const line of sds2.split('\n')) {
    const [sub, root] = line.split('=')
    if (sub && root && DOC_ROOT.test(root.trim()))
      sdsRoots.set(sub.trim().toLowerCase(), root.trim())
  }

  const sites: BackupSite[] = []
  const add = (domain: string, docRoot: string | null, extra: string[] = []) => {
    if (!HOST.test(domain) || !docRoot || sites.some((s) => s.docRoot === docRoot)) return
    const wp = wpConfigs.get(docRoot)
    sites.push({
      domain,
      docRoot,
      aliases: [...new Set([...aliasesOf(domain), ...extra])].filter((a) => HOST.test(a)),
      wordpress: wp !== undefined,
      dbName: wp ? wpDbName(wp) : null,
    })
  }
  if (mainDomain) {
    add(mainDomain, docRootOf(mainDomain, 'public_html'), main?.lists.parked_domains ?? [])
  }
  for (const [addonDomain, sub] of Object.entries(main?.maps.addon_domains ?? {})) {
    add(addonDomain.toLowerCase(), docRootOf(sub, sdsRoots.get(sub.toLowerCase()) ?? null))
  }
  for (const sub of main?.lists.sub_domains ?? []) {
    add(sub.toLowerCase(), docRootOf(sub, sdsRoots.get(sub.toLowerCase()) ?? null))
  }
  if (!sites.length && !mainDomain) {
    // No account data: offer the usual document root by itself.
    sites.push({
      domain: 'site.invalid',
      docRoot: 'public_html',
      aliases: [],
      wordpress: wpConfigs.has('public_html'),
      dbName: wpConfigs.has('public_html') ? wpDbName(wpConfigs.get('public_html')!) : null,
    })
  }
  const user = main?.scalars.user ?? /_([a-z][a-z0-9]{0,15})$/.exec(top as string)?.[1] ?? null
  return { user, mainDomain, sites, databases: dumps.sort((a, b) => a.dump.localeCompare(b.dump)) }
}
