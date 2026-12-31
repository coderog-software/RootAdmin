import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * Accounts at other services the panel works with, starting with DNS
 * providers. A row is one login; what it can do follows from its provider.
 */
export default class extends BaseSchema {
  async up() {
    this.schema.createTable('connections', (table) => {
      table.string('id', 36).primary()
      table.string('provider', 40).notNullable()
      table.string('name', 80).notNullable()
      // How it signs in. Only "token" today; "oauth" can join it.
      table.string('auth', 20).notNullable().defaultTo('token')
      // JSON, encrypted: what `auth` needs.
      table.text('credential').notNullable()
      // Add missing records without being asked each time.
      table.boolean('auto').notNullable().defaultTo(true)
      // JSON: the domains this login can change, as last seen.
      table.text('zones').notNullable()
      table.string('last_error', 1000).nullable()
      table.timestamp('checked_at').nullable()
      table.timestamp('created_at').notNullable()
      table.timestamp('updated_at').nullable()
    })
  }

  async down() {
    this.schema.dropTable('connections')
  }
}
