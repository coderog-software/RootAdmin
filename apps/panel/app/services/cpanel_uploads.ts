import { rm } from 'node:fs/promises'
import { DateTime } from 'luxon'
import env from '#start/env'
import CpanelImport from '#models/cpanel_import'

/** Largest cPanel backup accepted, uploaded or fetched (M18). */
export function maxUploadMb() {
  return env.get('CPANEL_IMPORT_MAX_MB') ?? 8192
}

/** Uploaded backups older than a day are deleted, imported or not. */
export async function removeExpired() {
  const old = await CpanelImport.query().where('expires_at', '<', DateTime.now().toSQL()!)
  for (const row of old) {
    await rm(row.archivePath, { force: true })
    await row.delete()
  }
}
