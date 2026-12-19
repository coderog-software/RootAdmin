import { BaseSchema } from '@adonisjs/lucid/schema'

/** M14 part 3: outside MCP servers whose tools the panel may call. */
export default class extends BaseSchema {
  async up() {
    this.schema.createTable('mcp_servers', (table) => {
      table.string('id', 36).primary()
      table.string('name', 80).notNullable()
      table.string('url', 500).notNullable()
      // Bearer token, encrypted with APP_KEY. Never shown again.
      table.text('token').nullable()
      table.boolean('enabled').notNullable().defaultTo(true)
      table.string('server_name', 100).nullable()
      // JSON: tools as last listed by the server.
      table.text('tools').notNullable().defaultTo('[]')
      // JSON: { toolName: hash } for tools an admin turned on, as reviewed.
      table.text('approved').notNullable().defaultTo('{}')
      table.timestamp('last_synced_at').nullable()
      table.string('last_error', 500).nullable()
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
    this.schema.dropTable('mcp_servers')
  }
}
