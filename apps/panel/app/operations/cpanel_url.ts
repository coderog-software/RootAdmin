import vine from '@vinejs/vine'
import { createWriteStream } from 'node:fs'
import { mkdir, rm } from 'node:fs/promises'
import { dirname } from 'node:path'
import { DateTime } from 'luxon'
import CpanelImport from '#models/cpanel_import'
import { defineOperation } from '#app/operations/registry'
import { summarize } from '#services/cpanel_backup'
import { maxUploadMb, removeExpired } from '#services/cpanel_uploads'
import { normalizeHttpUrl, safeDownload } from '#services/safe_http'

/**
 * cPanel import from a link (M18): the panel downloads a full backup from an
 * https URL (a signed storage link, a file on the old host) instead of the
 * person downloading and uploading it. Public addresses only, every redirect
 * checked again, size capped. The URL is a sensitive field because signed
 * links carry their own credentials. The result is an upload for cpanel.import.
 */

/** Tests trust their own https server. */
export const urlTestOptions: { ca?: string; privateOk?: boolean } = {}

defineOperation({
  name: 'cpanel.fetch_url',
  version: 1,
  title: 'Fetch a cPanel backup from a link',
  description:
    'Downloads a cPanel full backup from an https link (public addresses only, redirects checked) and reads its sites and databases. The result is an upload id for cpanel.import.',
  scope: 'projects:write',
  minRole: 'member',
  risk: 'medium',
  input: vine.create({
    url: vine.string().trim().maxLength(4000),
  }),
  fields: [
    {
      name: 'url',
      label: 'Backup link (https)',
      type: 'text',
      sensitive: true,
      help: 'A direct link to the .tar.gz, such as a signed storage link. Kept encrypted.',
    },
  ],
  idempotent: false,
  maxAttempts: 1,
  timeoutMs: 4 * 60 * 60 * 1000,
  async run(input: { url: string }, ctx) {
    const url = normalizeHttpUrl(input.url, { httpsOnly: true })
    if (!url) throw new Error('Enter an https link without a user name or password')
    await removeExpired()
    const row = new CpanelImport()
    row.id = crypto.randomUUID()
    const dest = CpanelImport.pathFor(row.id)
    await mkdir(dirname(dest), { recursive: true, mode: 0o700 })
    try {
      const got = await safeDownload(url, createWriteStream(dest, { mode: 0o600 }), {
        maxBytes: maxUploadMb() * 1024 * 1024,
        ca: urlTestOptions.ca,
        privateOk: urlTestOptions.privateOk,
      })
      const summary = await summarize(dest)
      let name = new URL(got.finalUrl).pathname.split('/').pop() ?? ''
      try {
        name = decodeURIComponent(name)
      } catch {}
      const fileName = name.replace(/[^A-Za-z0-9._ -]/g, '_').slice(0, 200) || 'backup.tar.gz'
      row.merge({
        fileName,
        size: got.size,
        sha256: got.sha256,
        status: 'uploaded',
        summary: JSON.stringify(summary),
        createdById: ctx.actor.id,
        expiresAt: DateTime.now().plus({ hours: 24 }),
      })
      await row.save()
      return { importId: row.id, fileName, size: got.size, summary }
    } catch (error) {
      await rm(dest, { force: true })
      throw error
    }
  },
})
