import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * M3: every change in RootAdmin is an operation. UI, API, CLI and MCP all
 * create rows here and the engine runs them.
 */
export default class extends BaseSchema {
  protected tableName = 'operations'

  async up() {
    this.schema.createTable(this.tableName, (table) => {
      table.string('id', 36).primary()
      table.string('name', 100).notNullable().index()
      table.integer('version').notNullable()
      // requested | awaiting_approval | queued | running | succeeded | failed | rejected | cancelled | needs_recovery
      table.string('status', 24).notNullable().index()
      table.string('risk', 16).notNullable()
      table.text('input').notNullable() // JSON; sensitive fields encrypted at rest
      table.string('input_hash', 64).notNullable() // SHA-256 of the canonical input, for idempotency
      table.text('result').nullable() // JSON
      table.text('error').nullable()
      table
        .integer('actor_id')
        .unsigned()
        .nullable()
        .references('id')
        .inTable('users')
        .onDelete('SET NULL')
      table.string('actor_kind', 16).notNullable()
      table.string('actor_name', 120).nullable()
      table.string('via', 8).notNullable() // ui | api | mcp | cli | system
      table.string('idempotency_key', 128).nullable()
      table.boolean('requires_approval').notNullable().defaultTo(false)
      table
        .integer('decided_by_id')
        .unsigned()
        .nullable()
        .references('id')
        .inTable('users')
        .onDelete('SET NULL')
      table.timestamp('decided_at').nullable()
      table.string('decision_note', 280).nullable()
      table.integer('attempts').notNullable().defaultTo(0)
      table.integer('max_attempts').notNullable().defaultTo(1)
      table.timestamp('run_after').nullable().index()
      table.timestamp('created_at').notNullable()
      table.timestamp('started_at').nullable()
      table.timestamp('finished_at').nullable()
      table.timestamp('updated_at').nullable()
      table.unique(['actor_id', 'idempotency_key'])
    })
  }

  async down() {
    this.schema.dropTable(this.tableName)
  }
}
