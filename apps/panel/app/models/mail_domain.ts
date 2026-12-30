import { randomUUID } from 'node:crypto'
import { beforeCreate } from '@adonisjs/lucid/orm'
import { MailDomainSchema } from '#database/schema'

/** A domain with mailboxes (M21). */
export default class MailDomain extends MailDomainSchema {
  static table = 'mail_domains'
  static selfAssignPrimaryKey = true

  @beforeCreate()
  static assignId(row: MailDomain) {
    row.id ??= randomUUID()
  }
}
