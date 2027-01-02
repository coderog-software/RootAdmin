import { randomUUID } from 'node:crypto'
import { beforeCreate } from '@adonisjs/lucid/orm'
import { PackageSchema } from '#database/schema'

/** Hosting package (M17): limits for a customer's projects and add-ons. Null = no limit. */
export default class Package extends PackageSchema {
  static table = 'packages'
  static selfAssignPrimaryKey = true

  @beforeCreate()
  static assignId(row: Package) {
    row.id ??= randomUUID()
  }
}
