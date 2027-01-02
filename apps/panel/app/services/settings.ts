import { DateTime } from 'luxon'
import db from '@adonisjs/lucid/services/db'
import Setting from '#models/setting'

/**
 * Instance-wide settings. Values are JSON. Reads are cached in memory for a
 * few seconds and the cache is dropped on every write, so a page view rarely
 * costs a query, and with several panel processes (M16) a change made on one
 * reaches the others within CACHE_MS.
 * Change settings through operations, not directly from controllers.
 */
const CACHE_MS = 5000
const cache = new Map<string, { value: unknown; at: number }>()

export const settings = {
  async get<T>(key: string, fallback: T): Promise<T> {
    const hit = cache.get(key)
    if (hit && Date.now() - hit.at < CACHE_MS) return hit.value as T
    const row = await Setting.find(key)
    const value = row ? (JSON.parse(row.value) as T) : fallback
    cache.set(key, { value, at: Date.now() })
    return value
  },

  /**
   * Store a value only if the key has none, and return the stored one. For
   * values made once, such as keys: when two panels race, both end up with
   * the same value.
   */
  async add<T>(key: string, value: T): Promise<T> {
    await db
      .table('settings')
      .insert({
        key,
        value: JSON.stringify(value),
        updated_at: DateTime.now().toSQL({ includeOffset: false }),
      })
      .onConflict('key')
      .ignore()
    cache.delete(key)
    const row = await Setting.findOrFail(key)
    return JSON.parse(row.value) as T
  },

  async set(key: string, value: unknown): Promise<void> {
    await Setting.updateOrCreate(
      { key },
      { value: JSON.stringify(value), updatedAt: DateTime.now() }
    )
    cache.delete(key)
  },

  /** For tests. */
  clearCache() {
    cache.clear()
  },
}

export interface MaintenanceMode {
  enabled: boolean
  message: string | null
}

export const maintenanceMode = () =>
  settings.get<MaintenanceMode>('maintenance_mode', { enabled: false, message: null })
