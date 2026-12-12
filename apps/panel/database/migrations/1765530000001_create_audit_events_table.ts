import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * Append-only audit trail. Each row stores the hash of the previous row, so
 * editing or deleting history breaks the chain and is detected.
 */
export default class extends BaseSchema {
  protected tableName = 'audit_events'

  async up() {
    this.schema.createTable(this.tableName, (table) => {
      table.increments('id')
      // Epoch milliseconds: an exact integer, so the hash recomputes identically on any database.
      table.bigInteger('at').notNullable().index()
      table.integer('actor_id').unsigned().nullable()
      table.string('actor_kind', 16).notNullable()
      table.string('actor_name', 120).nullable()
      table.string('via', 8).notNullable()
      table.string('action', 100).notNullable().index()
      table.string('target', 200).nullable()
      table.string('outcome', 16).notNullable() // success | failure | denied | pending
      table.string('ip', 64).nullable()
      table.text('meta').nullable() // JSON, secrets redacted
      table.string('prev_hash', 64).notNullable().unique() // one successor per row: the chain cannot fork
      table.string('hash', 64).notNullable().unique()
    })
  }

  async down() {
    this.schema.dropTable(this.tableName)
  }
}
