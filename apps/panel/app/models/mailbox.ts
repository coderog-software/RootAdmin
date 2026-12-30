import { randomUUID } from 'node:crypto'
import { beforeCreate } from '@adonisjs/lucid/orm'
import { MailboxSchema } from '#database/schema'

/** One mailbox. Its password is only on the server (M21). */
export default class Mailbox extends MailboxSchema {
  static table = 'mailboxes'
  static selfAssignPrimaryKey = true

  @beforeCreate()
  static assignId(row: Mailbox) {
    row.id ??= randomUUID()
  }
}
