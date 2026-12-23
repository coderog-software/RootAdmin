import { BaseSchema } from '@adonisjs/lucid/schema'

/** M6: custom domains routed by the edge proxy (Caddy) on a server, with automatic TLS. */
export default class extends BaseSchema {
  protected tableName = 'domains'

  async up() {
    this.schema.createTable(this.tableName, (table) => {
      table.string('id', 36).primary()
      table.string('hostname', 253).notNullable().unique()
      table
        .string('server_id', 36)
        .notNullable()
        .references('id')
        .inTable('servers')
        .onDelete('CASCADE')
      // Where the edge proxy sends traffic, e.g. 127.0.0.1:3000 (local or private network only).
      table.string('upstream', 120).notNullable()
      // pending | active | error
      table.string('status', 16).notNullable()
      table.text('last_error').nullable()
      // DNS check: JSON { a: [], aaaa: [], cname: [], pointsToServer: bool, checkedAt }
      table.text('dns').nullable()
      // TLS check from the server: JSON { issuer, notAfter, valid, checkedAt }
      table.text('tls').nullable()
      table.timestamp('applied_at').nullable()
      table
        .integer('created_by_id')
        .unsigned()
        .nullable()
        .references('id')
        .inTable('users')
        .onDelete('SET NULL')
      table.timestamp('created_at').notNullable()
      table.timestamp('updated_at').nullable()
    })
  }

  async down() {
    this.schema.dropTable(this.tableName)
  }
}
