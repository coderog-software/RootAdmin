import { randomUUID } from 'node:crypto'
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
}
