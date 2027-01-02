import vine from '@vinejs/vine'
import { randomBytes } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { mkdir, rm } from 'node:fs/promises'
import { dirname } from 'node:path'
import { DateTime } from 'luxon'
import CpanelImport from '#models/cpanel_import'
import { defineOperation } from '#app/operations/registry'
import { summarize } from '#services/cpanel_backup'
import { api2, checkAccount, listFullBackups, uapi, type CpanelAccount } from '#services/cpanel_api'
import { downloadFtps } from '#services/ftps'
import { maxUploadMb, removeExpired } from '#services/cpanel_uploads'

/**
 * cPanel import, option B (M18): connect with an API token instead of
 * uploading a file. cPanel makes a full backup in the home folder; a
 * throwaway FTP account that can see only one new folder is created, the
 * backup is moved into it and downloaded over FTPS (TLS on both
 * connections), then the FTP account, its folder and the backup are
 * deleted on cPanel whatever happened. The result is an upload like
 * option A's, ready for cpanel.import.
 */

/** Tests shorten the waits and trust their own FTP server. */
export const fetchTiming = { pollMs: 15_000, maxWaitMs: 3 * 60 * 60 * 1000 }
export const ftpTestOptions: {
  ca?: string
  privateOk?: boolean
  port?: number
  address?: string
} = {}

const BACKUP_FILE = /^backup-[0-9._-]+_[a-z0-9_-]+\.tar\.gz$/i
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

type FetchInput = { host: string; port?: number; user: string; token: string }

defineOperation({
  name: 'cpanel.fetch',
  version: 1,
  title: 'Fetch a backup from a cPanel account',
  description:
    'Asks cPanel (with an API token) to make a full backup, downloads it over FTPS through a temporary FTP account that sees only that file, then removes the FTP account and the backup from cPanel. The result is an upload id for cpanel.import. Takes as long as cPanel needs to make the backup.',
  scope: 'projects:write',
  minRole: 'member',
  risk: 'medium',
  input: vine.create({
    host: vine.string().trim().toLowerCase().maxLength(253),
    port: vine.number().withoutDecimals().range([1, 65535]).optional(),
    user: vine.string().trim().maxLength(32),
    token: vine.string().trim().maxLength(64),
  }),
  fields: [
    {
      name: 'host',
      label: 'cPanel host',
      type: 'text',
      help: 'The server name you sign in to cPanel at, such as server1.example.com',
    },
    { name: 'port', label: 'Port', type: 'text', optional: true, help: 'Usually 2083' },
    { name: 'user', label: 'cPanel user name', type: 'text' },
    {
      name: 'token',
      label: 'API token',
      type: 'text',
      sensitive: true,
      help: 'cPanel > Security > Manage API Tokens. Used for this fetch only; delete it afterwards.',
    },
  ],
  idempotent: false,
  maxAttempts: 1,
  timeoutMs: 4 * 60 * 60 * 1000,
  async run(input: FetchInput, ctx) {
    const account: CpanelAccount = {
      host: input.host,
      port: input.port ?? 2083,
      user: input.user,
      token: input.token,
    }
    checkAccount(account)
    await removeExpired()
    const maxBytes = maxUploadMb() * 1024 * 1024

    // Which domain FTP accounts are named under, and which backups exist already.
    const domains = await uapi(account, 'DomainInfo', 'list_domains')
    const mainDomain = String(domains?.main_domain ?? '')
    if (!mainDomain) throw new Error('cPanel did not name the main domain')
    const existing = await listFullBackups(account)
    const before = new Set(existing.map((b) => b.file))

    await uapi(account, 'Backup', 'fullbackup_to_homedir', { homedir: 'include' })

    const started = Date.now()
    let file = ''
    while (!file) {
      if (Date.now() - started > fetchTiming.maxWaitMs) {
        throw new Error('cPanel did not finish the backup in time')
      }
      await sleep(fetchTiming.pollMs)
      const listed = await listFullBackups(account)
      const fresh = listed.filter((b) => !before.has(b.file))
      const failed = fresh.find((b) => /fail|error/i.test(b.status))
      if (failed) throw new Error(`cPanel could not make the backup (${failed.status})`)
      const done = fresh.find((b) => b.status.toLowerCase() === 'complete')
      if (done) file = done.file
    }
    if (!BACKUP_FILE.test(file)) throw new Error('cPanel named the backup unexpectedly')

    const tag = randomBytes(4).toString('hex')
    const ftpUser = `raimport${tag}`
    const folder = `rootadmin-import-${tag}`
    const password = randomBytes(24).toString('base64url')
    const row = new CpanelImport()
    row.id = crypto.randomUUID()
    const dest = CpanelImport.pathFor(row.id)
    let ftpMade = false
    let moved = false
    try {
      await uapi(account, 'Ftp', 'add_ftp', {
        user: ftpUser,
        pass: password,
        domain: mainDomain,
        homedir: folder,
        quota: '0',
      })
      ftpMade = true
      await api2(account, 'Fileman', 'fileop', {
        op: 'move',
        sourcefiles: encodeURIComponent(file),
        destfiles: encodeURIComponent(folder),
        doubledecode: '1',
      })
      moved = true
      await mkdir(dirname(dest), { recursive: true, mode: 0o700 })
      const got = await downloadFtps(
        {
          host: account.host,
          port: ftpTestOptions.port,
          user: `${ftpUser}@${mainDomain}`,
          password,
          file,
          maxBytes,
          ca: ftpTestOptions.ca,
          address: ftpTestOptions.address,
          privateOk: ftpTestOptions.privateOk,
        },
        createWriteStream(dest, { mode: 0o600 })
      )
      const summary = await summarize(dest)
      row.merge({
        fileName: file,
        size: got.size,
        sha256: got.sha256,
        status: 'uploaded',
        summary: JSON.stringify(summary),
        createdById: ctx.actor.id,
        expiresAt: DateTime.now().plus({ hours: 24 }),
      })
      await row.save()
      return { importId: row.id, fileName: file, size: got.size, summary }
    } catch (error) {
      await rm(dest, { force: true })
      throw error
    } finally {
      // Leave nothing behind on cPanel: the account's whole site is in that file.
      if (ftpMade) {
        await uapi(account, 'Ftp', 'delete_ftp', {
          user: ftpUser,
          domain: mainDomain,
          destroy: '1',
        }).catch(() => {})
      }
      if (!moved) {
        await api2(account, 'Fileman', 'fileop', {
          op: 'unlink',
          sourcefiles: encodeURIComponent(file),
          doubledecode: '1',
        }).catch(() => {})
      }
    }
  },
})
