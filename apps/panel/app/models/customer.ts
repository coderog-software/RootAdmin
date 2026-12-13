import { randomUUID } from 'node:crypto'
import { beforeCreate } from '@adonisjs/lucid/orm'
import { CustomerSchema } from '#database/schema'

/** Hosting customer (M17): owns projects and add-ons, limited by a package. */
export default class Customer extends CustomerSchema {
  static table = 'customers'
  static selfAssignPrimaryKey = true

  @beforeCreate()
  static assignId(row: Customer) {
    row.id ??= randomUUID()
  }
}
