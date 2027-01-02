import { randomUUID } from 'node:crypto'
import { beforeCreate } from '@adonisjs/lucid/orm'
import { OauthConnectionSchema } from '#database/schema'

/** One app a person allowed to act for them over MCP (ADR 0052). */
export default class OauthConnection extends OauthConnectionSchema {
  static table = 'oauth_connections'
  static selfAssignPrimaryKey = true

  @beforeCreate()
  static assignId(c: OauthConnection) {
    c.id ??= randomUUID()
  }
}
