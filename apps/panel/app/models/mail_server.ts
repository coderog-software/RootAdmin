import { randomUUID } from 'node:crypto'
import encryption from '@adonisjs/core/services/encryption'
import { beforeCreate } from '@adonisjs/lucid/orm'
import { MailServerSchema } from '#database/schema'

/** The mail server of one server (M21). */
export default class MailServer extends MailServerSchema {
  static table = 'mail_servers'
  static selfAssignPrimaryKey = true

  @beforeCreate()
  static assignId(row: MailServer) {
    row.id ??= randomUUID()
  }

  setRelaySecret(secret: string | null) {
    this.relaySecret = secret ? encryption.encrypt(secret) : null
  }

  revealRelaySecret(): string | null {
    return this.relaySecret ? encryption.decrypt<string>(this.relaySecret) : null
  }
}
