import { hostname } from 'node:os'
import { randomBytes } from 'node:crypto'
import { DateTime } from 'luxon'
import db from '@adonisjs/lucid/services/db'

/**
 * Leases (M16): with several panel processes sharing one database, work that
 * must run once (the scheduler) runs only in the process holding its lease.
 * The holder renews it on every run; if that process dies, another takes the
 * lease once it expires.
 */

/** This process, for the holder column. */
export const PROCESS_ID = `${hostname().slice(0, 50)}:${process.pid}:${randomBytes(4).toString('hex')}`

const sql = (d: DateTime) => d.toUTC().toSQL({ includeOffset: false })!
const affected = (r: unknown) => Number(Array.isArray(r) ? r[0] : r) > 0

/** Take or renew a lease for `seconds`. True when this process holds it. */
export async function holdLease(
  name: string,
  seconds: number,
  now = DateTime.now(),
  holder = PROCESS_ID
) {
  const expires = sql(now.plus({ seconds }))
  await db
    .table('panel_leases')
    .insert({ name, holder, expires_at: expires })
    .onConflict('name')
    .ignore()
  const changed = await db
    .from('panel_leases')
    .where('name', name)
    .where((q) => q.where('holder', holder).orWhere('expires_at', '<', sql(now)))
    .update({ holder, expires_at: expires })
  return affected(changed)
}

/** Who holds a lease now, or null. */
export async function leaseHolder(name: string, now = DateTime.now()) {
  const row = await db
    .from('panel_leases')
    .where('name', name)
    .where('expires_at', '>=', sql(now))
    .first()
  return (row?.holder as string | undefined) ?? null
}
