import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * Browser sign-in for MCP clients (ADR 0052). A connection is one app a person
 * allowed to act for them. Codes and tokens are stored as hashes only.
 */
export default class extends BaseSchema {
  async up() {
    this.schema.createTable('oauth_connections', (table) => {
      table.string('id', 36).primary()
      table
        .integer('user_id')
        .unsigned()
        .notNullable()
        .references('id')
        .inTable('users')
        .onDelete('CASCADE')
        .index()
      table.string('client_id', 512).notNullable() // the URL of the app's metadata document
      table.string('client_name', 80).notNullable()
      table.string('level', 16).notNullable() // read | operate | full
      table.timestamp('created_at').notNullable()
      table.timestamp('activated_at').nullable() // when the app collected its first token
      table.timestamp('last_used_at').nullable()
      table.timestamp('revoked_at').nullable()
    })
    this.schema.createTable('oauth_tokens', (table) => {
      table.increments('id')
      table
        .string('connection_id', 36)
        .notNullable()
        .references('id')
        .inTable('oauth_connections')
        .onDelete('CASCADE')
        .index()
      table.string('kind', 8).notNullable() // code | access | refresh
      table.string('hash', 64).notNullable().unique()
      table.string('redirect_uri', 1024).nullable() // codes only
      table.string('code_challenge', 64).nullable() // codes only
      table.timestamp('expires_at').notNullable()
      table.timestamp('used_at').nullable() // codes and refresh tokens work once
      table.timestamp('created_at').notNullable()
    })
    // Which connection asked for an operation; kept after it is disconnected.
    this.schema.alterTable('operations', (table) => {
      table.string('connection_id', 36).nullable()
    })
  }

  async down() {
    this.schema.alterTable('operations', (table) => {
      table.dropColumn('connection_id')
    })
    this.schema.dropTable('oauth_tokens')
    this.schema.dropTable('oauth_connections')
  }
}
