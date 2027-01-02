import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * M18: plugins. Each is an HTTPS service the panel calls with signed
 * requests (ADR 0039). Its manifest is used only as an admin approved it;
 * a changed manifest waits in `pending_manifest` until approved.
 */
export default class extends BaseSchema {
  async up() {
    this.schema.createTable('plugins', (table) => {
      table.uuid('id').primary()
      table.string('slug', 40).notNullable().unique()
      table.string('name', 80).notNullable()
      table.string('version', 40).notNullable()
      table.string('url', 500).notNullable()
      // Allowed to live on a private or loopback address (set by the admin).
      table.boolean('private_ok').notNullable().defaultTo(false)
      table.boolean('enabled').notNullable().defaultTo(true)
      table.text('manifest').notNullable()
      table.string('manifest_hash', 64).notNullable()
      table.text('pending_manifest').nullable()
      // Signing secret, encrypted with APP_KEY.
      table.text('secret').notNullable()
      // The plugin acts as this AI-agent user, so policies and approvals apply.
      table
        .integer('agent_user_id')
        .unsigned()
        .nullable()
        .references('id')
        .inTable('users')
        .onDelete('SET NULL')
      table.string('last_error', 500).nullable()
      table.timestamp('last_called_at').nullable()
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
    this.schema.dropTable('plugins')
  }
}
