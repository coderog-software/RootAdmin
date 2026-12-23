import { randomUUID } from 'node:crypto'
import { beforeCreate } from '@adonisjs/lucid/orm'
import { AlertRuleSchema } from '#database/schema'

export default class AlertRule extends AlertRuleSchema {
  static table = 'alert_rules'
  static selfAssignPrimaryKey = true

  @beforeCreate()
  static assignId(row: AlertRule) {
    row.id ??= randomUUID()
  }
}
