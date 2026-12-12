import { randomUUID } from 'node:crypto'
import { beforeCreate } from '@adonisjs/lucid/orm'
import { UptimeCheckSchema } from '#database/schema'

export default class UptimeCheck extends UptimeCheckSchema {
  static table = 'uptime_checks'
  static selfAssignPrimaryKey = true

  @beforeCreate()
  static assignId(row: UptimeCheck) {
    row.id ??= randomUUID()
  }
}
