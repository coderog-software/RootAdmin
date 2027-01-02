import { randomUUID } from 'node:crypto'
import encryption from '@adonisjs/core/services/encryption'
import { beforeCreate } from '@adonisjs/lucid/orm'
import { PluginSchema } from '#database/schema'
import type { PluginManifest } from '#services/plugins'

export default class Plugin extends PluginSchema {
  static table = 'plugins'
  static selfAssignPrimaryKey = true

  @beforeCreate()
  static assignId(row: Plugin) {
    row.id ??= randomUUID()
  }

  setSecret(secret: string) {
    this.secret = encryption.encrypt(secret)
  }

  revealSecret(): string {
    return encryption.decrypt<string>(this.secret) ?? ''
  }

  /** The manifest as the admin approved it. */
  get approved(): PluginManifest {
    return JSON.parse(this.manifest) as PluginManifest
  }

  get pending(): PluginManifest | null {
    return this.pendingManifest ? (JSON.parse(this.pendingManifest) as PluginManifest) : null
  }
}
