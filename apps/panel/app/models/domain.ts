import { randomUUID } from 'node:crypto'
import { beforeCreate } from '@adonisjs/lucid/orm'
import { DomainSchema } from '#database/schema'

export default class Domain extends DomainSchema {
  static table = 'domains'
  static selfAssignPrimaryKey = true

  @beforeCreate()
  static assignId(domain: Domain) {
    domain.id ??= randomUUID()
  }
}
