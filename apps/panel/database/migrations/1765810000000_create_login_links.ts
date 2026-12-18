import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * M17 part 4: one-click sign-in from a billing system (WHMCS). A link works
 * once, for 60 seconds, and only for a customer's or reseller's person.
 * Only a hash of the token is stored.
 */
export default class extends BaseSchema {
  async up() {
    this.schema.createTable('login_links', (table) => {
      table.increments('id')
      table
        .integer('user_id')
        .unsigned()
        .notNullable()
        .references('id')
        .inTable('users')
        .onDelete('CASCADE')
      table.string('token_hash', 64).notNullable().unique()
      table
        .integer('created_by_id')
        .unsigned()
        .nullable()
        .references('id')
        .inTable('users')
        .onDelete('SET NULL')
      table.timestamp('expires_at').notNullable()
      table.timestamp('used_at').nullable()
      table.timestamp('created_at').notNullable()
    })
  }

  async down() {
    this.schema.dropTable('login_links')
  }
}
