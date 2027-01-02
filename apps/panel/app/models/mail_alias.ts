import { randomUUID } from 'node:crypto'
import { beforeCreate } from '@adonisjs/lucid/orm'
import { MailAliasSchema } from '#database/schema'

/** Another address of a mailbox (M21). */
export default class MailAlias extends MailAliasSchema {
  static table = 'mail_aliases'
  static selfAssignPrimaryKey = true

  @beforeCreate()
  static assignId(row: MailAlias) {
    row.id ??= randomUUID()
  }
}
