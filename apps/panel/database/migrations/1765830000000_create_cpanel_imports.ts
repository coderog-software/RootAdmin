import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * M18: cPanel backups uploaded for an import. The archive sits in
 * tmp/imports until the import is done or it expires (24 hours).
 */
export default class extends BaseSchema {
  async up() {
    this.schema.createTable('cpanel_imports', (table) => {
      table.uuid('id').primary()
      table.string('file_name', 255).notNullable()
      table.bigInteger('size').notNullable()
      table.string('sha256', 64).notNullable()
      table.string('status', 16).notNullable()
      table.text('summary').notNullable()
      // The server whose agent may download the archive, set when an import starts.
      table.uuid('server_id').nullable()
      table
        .integer('created_by_id')
        .unsigned()
        .nullable()
        .references('id')
        .inTable('users')
        .onDelete('SET NULL')
      table.timestamp('expires_at').notNullable()
      table.timestamp('created_at').notNullable()
      table.timestamp('updated_at').nullable()
    })
  }

  async down() {
    this.schema.dropTable('cpanel_imports')
  }
}
