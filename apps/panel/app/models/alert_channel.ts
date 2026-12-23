import { randomBytes, randomUUID } from 'node:crypto'
import encryption from '@adonisjs/core/services/encryption'
import { beforeCreate } from '@adonisjs/lucid/orm'
import { AlertChannelSchema } from '#database/schema'

export default class AlertChannel extends AlertChannelSchema {
  static table = 'alert_channels'
  static selfAssignPrimaryKey = true

  @beforeCreate()
  static assignId(row: AlertChannel) {
    row.id ??= randomUUID()
  }

  setTarget(url: string) {
    this.target = encryption.encrypt(url)
  }

  revealTarget(): string {
    return encryption.decrypt<string>(this.target) ?? ''
  }

  /** New HMAC key for a generic webhook, stored encrypted. Returns the plain value. */
  rotateSecret(): string {
    const secret = randomBytes(24).toString('base64url')
    this.secret = encryption.encrypt(secret)
    return secret
  }

  revealSecret(): string | null {
    return this.secret ? encryption.decrypt<string>(this.secret) : null
  }
}
