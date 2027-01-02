import { randomUUID } from 'node:crypto'
import { beforeCreate } from '@adonisjs/lucid/orm'
import { DomainClaimSchema } from '#database/schema'

/** A domain a reseller proves it controls with a DNS TXT record (M17 part 3). */
export default class DomainClaim extends DomainClaimSchema {
  static table = 'domain_claims'
  static selfAssignPrimaryKey = true

  @beforeCreate()
  static assignId(row: DomainClaim) {
    row.id ??= randomUUID()
  }

  /** The TXT record to add: its name and value. */
  get record() {
    return {
      name: `_rootadmin-challenge.${this.hostname}`,
      value: `rootadmin-verify=${this.token}`,
    }
  }
}
