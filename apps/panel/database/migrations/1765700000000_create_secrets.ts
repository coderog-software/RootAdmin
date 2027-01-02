import { BaseSchema } from '@adonisjs/lucid/schema'

/** M15 part 3: the secrets vault. Values are sealed with the vault key, never shown. */
export default class extends BaseSchema {
  async up() {
    this.schema.createTable('secrets', (table) => {
      table.string('id', 36).primary()
      table.string('name', 64).notNullable()
      // Null for a shared secret that every project can use.
      table
        .string('project_id', 36)
        .nullable()
        .references('id')
        .inTable('projects')
        .onDelete('CASCADE')
      table.string('description', 200).nullable()
      // AES-256-GCM, bound to id and version (see app/services/vault.ts).
      table.text('value').notNullable()
      table.integer('version').notNullable().defaultTo(1)
      table.timestamp('last_used_at').nullable()
      table
        .integer('updated_by_id')
        .unsigned()
        .nullable()
        .references('id')
        .inTable('users')
        .onDelete('SET NULL')
      table.timestamp('created_at').notNullable()
      table.timestamp('updated_at').nullable()
      table.index(['name'])
    })
  }

  async down() {
    this.schema.dropTable('secrets')
  }
}
