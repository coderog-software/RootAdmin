import { randomUUID } from 'node:crypto'
import { beforeCreate } from '@adonisjs/lucid/orm'
import { ResellerSchema } from '#database/schema'

/**
 * Reseller (M17 part 3): owns hosting customers and its own packages, all
 * within a pool package the provider sets, and may brand the panel.
 */
export default class Reseller extends ResellerSchema {
  static table = 'resellers'
  static selfAssignPrimaryKey = true

  @beforeCreate()
  static assignId(row: Reseller) {
    row.id ??= randomUUID()
  }
}
