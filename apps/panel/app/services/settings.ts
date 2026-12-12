import { DateTime } from 'luxon'
import Setting from '#models/setting'

/**
 * Instance-wide settings. Values are JSON. Reads are cached in memory and
 * the cache is dropped on every write, so a page view costs no query.
 * Change settings through operations, not directly from controllers.
 */
const cache = new Map<string, unknown>()

export const settings = {
  async get<T>(key: string, fallback: T): Promise<T> {
    if (cache.has(key)) return cache.get(key) as T
    const row = await Setting.find(key)
    const value = row ? (JSON.parse(row.value) as T) : fallback
    cache.set(key, value)
    return value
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
