import db from '@adonisjs/lucid/services/db'
import { randomUUID } from 'node:crypto'
import { DateTime } from 'luxon'
import { beforeCreate } from '@adonisjs/lucid/orm'
import { SecretSchema } from '#database/schema'
import EnvVar from '#models/env_var'
import { mask, open, referencesIn, seal } from '#services/vault'

export default class Secret extends SecretSchema {
  static table = 'secrets'
  static selfAssignPrimaryKey = true

  @beforeCreate()
  static assignId(row: Secret) {
    row.id ??= randomUUID()
    row.version ??= 1
  }

  /** Seal a new value. Bumps the version, so the old sealed value no longer opens. */
  setValue(value: string) {
    this.id ??= randomUUID()
    this.version = this.value ? (this.version ?? 1) + 1 : (this.version ?? 1)
    this.value = seal(this.id, this.version, value)
  }

  reveal(): string {
    return open(this.id, this.version, this.value)
  }

  /**
   * The secret with this name that a project sees: its own first, then the
   * shared one. A hosting customer's project (M17) sees only its own: shared
   * secrets are the provider's.
   */
  static async visibleTo(projectId: string | null) {
    const owner = projectId
      ? await db.from('projects').where('id', projectId).select('customer_id').first()
      : null
    const ownOnly = Boolean(owner?.customer_id)
    const rows = await Secret.query()
      .where((q) => {
        if (!ownOnly) q.whereNull('project_id')
        if (projectId) q.orWhere('project_id', projectId)
      })
      .orderBy('name')
    const byName = new Map<string, Secret>()
    for (const r of rows) {
      const current = byName.get(r.name)
      if (!current || (r.projectId && !current.projectId)) byName.set(r.name, r)
    }
    return byName
  }

  /**
   * Values for the given names, for a deploy of this project. Marks them used.
   * Throws when one is missing, so a deploy never starts with a hole in its env.
   */
  static async valuesFor(projectId: string, names: string[]) {
    const out = new Map<string, string>()
    if (!names.length) return out
    const visible = await Secret.visibleTo(projectId)
    const missing = names.filter((n) => !visible.has(n))
    if (missing.length) throw new Error(`Secret ${missing.join(', ')} is not in the vault`)
    const now = DateTime.now()
    for (const n of names) {
      const s = visible.get(n)!
      out.set(n, s.reveal())
      s.lastUsedAt = now
      await s.save()
    }
    return out
  }

  /**
   * Hide every secret this project can see from a piece of text (logs).
   * With 'all', every secret in the vault.
   */
  static async maskFor(projectId: string | null | 'all', text: string) {
    if (!text) return text
    let rows: Secret[]
    if (projectId === 'all') rows = await Secret.all()
    else {
      const visible = await Secret.visibleTo(projectId)
      rows = [...visible.values()]
    }
    const values: string[] = []
    for (const s of rows) {
      try {
        values.push(s.reveal())
      } catch {
        // A secret sealed with another key cannot leak through here either.
      }
    }
    return mask(text, values)
  }

  /** Where each secret is used: "project id/environment/KEY" per secret name. */
  static async usage(projectId?: string) {
    const q = EnvVar.query()
    if (projectId) q.where('project_id', projectId)
    const uses = new Map<string, { projectId: string; environment: string; key: string }[]>()
    for (const v of await q) {
      for (const name of referencesIn(v.revealValue())) {
        const list = uses.get(name) ?? []
        list.push({ projectId: v.projectId, environment: v.environment, key: v.key })
        uses.set(name, list)
      }
    }
    return uses
  }
}
