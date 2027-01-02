import { randomUUID } from 'node:crypto'
import { beforeCreate } from '@adonisjs/lucid/orm'
import { BuildSchema } from '#database/schema'

export default class Build extends BuildSchema {
  static table = 'builds'
  static selfAssignPrimaryKey = true

  @beforeCreate()
  static assignId(build: Build) {
    build.id ??= randomUUID()
  }
}
