import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * M2: roles, principal kind (human or AI agent), two-factor fields.
 */
export default class extends BaseSchema {
  protected tableName = 'users'

  async up() {
    this.schema.alterTable(this.tableName, (table) => {
      // owner | admin | member | viewer
      table.string('role', 16).notNullable().defaultTo('member')
      // human | agent. Agents authenticate with API tokens only.
      table.string('kind', 16).notNullable().defaultTo('human')
      table.string('description', 280).nullable()
      table.timestamp('disabled_at').nullable()
      table.timestamp('last_login_at').nullable()
      // TOTP secret, encrypted with APP_KEY. Null until 2FA is confirmed.
      table.text('mfa_secret').nullable()
      table.timestamp('mfa_enabled_at').nullable()
      // Last accepted TOTP time step, to refuse replays of the same code.
      table.bigInteger('mfa_last_step').nullable()
      // JSON array of scrypt hashes of one-time recovery codes.
      table.text('mfa_recovery_codes').nullable()
    })
    // The first account (created by setup) is the owner.
    this.defer(async (db) => {
      const first = await db.from(this.tableName).orderBy('id').first()
      if (first) await db.from(this.tableName).where('id', first.id).update({ role: 'owner' })
    })
  }

  async down() {
    this.schema.alterTable(this.tableName, (table) => {
      table.dropColumns(
        'role',
        'kind',
        'description',
        'disabled_at',
        'last_login_at',
        'mfa_secret',
        'mfa_enabled_at',
        'mfa_last_step',
        'mfa_recovery_codes'
      )
    })
  }
}
