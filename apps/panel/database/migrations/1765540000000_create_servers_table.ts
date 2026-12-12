import { BaseSchema } from '@adonisjs/lucid/schema'

/** M4: servers running the RootAdmin agent. */
export default class extends BaseSchema {
  protected tableName = 'servers'

  async up() {
    this.schema.createTable(this.tableName, (table) => {
      table.string('id', 36).primary()
      table.string('name', 80).notNullable()
      // One-time enrollment code (SHA-256), cleared once used.
      table.string('enroll_code_hash', 64).nullable().unique()
      table.timestamp('enroll_expires_at').nullable()
      // Agent credential (SHA-256 of the secret). Null = not enrolled or revoked.
      table.string('token_hash', 64).nullable()
      table.string('hostname', 255).nullable()
      table.string('os', 120).nullable()
      table.string('arch', 32).nullable()
      table.string('kernel', 120).nullable()
      table.string('agent_version', 40).nullable()
      table.string('remote_ip', 64).nullable()
      table.text('facts').nullable() // JSON
      table.text('metrics').nullable() // JSON, latest heartbeat
      table.timestamp('last_seen_at').nullable()
      table.timestamp('enrolled_at').nullable()
      table.timestamp('disabled_at').nullable()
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

    this.schema.createTable('server_jobs', (table) => {
      table.string('id', 36).primary()
      table
        .string('server_id', 36)
        .notNullable()
        .references('id')
        .inTable('servers')
        .onDelete('CASCADE')
      table
        .string('operation_id', 36)
        .nullable()
        .references('id')
        .inTable('operations')
        .onDelete('SET NULL')
      table.string('kind', 60).notNullable()
      table.text('args').notNullable() // JSON
      // pending | sent | succeeded | failed | expired
      table.string('status', 16).notNullable()
      table.text('result').nullable() // JSON
      table.text('error').nullable()
      table.timestamp('created_at').notNullable()
      table.timestamp('sent_at').nullable()
      table.timestamp('finished_at').nullable()
      table.timestamp('expires_at').notNullable()
      table.index(['server_id', 'status'])
    })
  }

  async down() {
    this.schema.dropTable('server_jobs')
    this.schema.dropTable(this.tableName)
  }
}
