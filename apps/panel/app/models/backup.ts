import { randomUUID } from 'node:crypto'
import { beforeCreate } from '@adonisjs/lucid/orm'
import { BackupSchema } from '#database/schema'

export default class Backup extends BackupSchema {
  static table = 'backups'
  static selfAssignPrimaryKey = true

  @beforeCreate()
  static assignId(row: Backup) {
    row.id ??= randomUUID()
  }
}
