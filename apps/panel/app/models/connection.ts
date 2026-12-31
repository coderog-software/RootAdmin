import { randomUUID } from 'node:crypto'
import encryption from '@adonisjs/core/services/encryption'
import { beforeCreate } from '@adonisjs/lucid/orm'
import { ConnectionSchema } from '#database/schema'
import type { Zone } from '#services/dns_providers'

/** The key id is for services whose login has two parts. */
export type Credential = { token: string; keyId?: string }

export default class Connection extends ConnectionSchema {
  static table = 'connections'
  static selfAssignPrimaryKey = true

  @beforeCreate()
  static assignId(row: Connection) {
    row.id ??= randomUUID()
    row.auth ??= 'token'
    row.zones ??= '[]'
  }

  setCredential(value: Credential) {
    this.credential = encryption.encrypt(JSON.stringify(value))
  }

  revealCredential(): Credential {
    const text = encryption.decrypt<string>(this.credential)
    if (!text) throw new Error(`The login of ${this.name} cannot be read; enter it again`)
    return JSON.parse(text) as Credential
  }

  get zoneList(): Zone[] {
    return JSON.parse(this.zones ?? '[]') as Zone[]
  }
}
