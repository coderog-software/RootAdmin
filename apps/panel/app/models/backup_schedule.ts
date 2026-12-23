import { randomUUID } from 'node:crypto'
import { beforeCreate } from '@adonisjs/lucid/orm'
import { BackupScheduleSchema } from '#database/schema'

export default class BackupSchedule extends BackupScheduleSchema {
  static table = 'backup_schedules'
  static selfAssignPrimaryKey = true

  @beforeCreate()
  static assignId(row: BackupSchedule) {
    row.id ??= randomUUID()
  }
}
