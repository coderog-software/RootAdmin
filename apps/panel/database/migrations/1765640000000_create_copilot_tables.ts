import { BaseSchema } from '@adonisjs/lucid/schema'

/** M13: AI copilot conversations, messages and the change plans it proposes. */
export default class extends BaseSchema {
  async up() {
    this.schema.createTable('copilot_conversations', (table) => {
      table.string('id', 36).primary()
      table
        .integer('user_id')
        .unsigned()
        .notNullable()
        .references('id')
        .inTable('users')
        .onDelete('CASCADE')
      table.string('title', 120).notNullable()
      table.timestamp('created_at').notNullable()
      table.timestamp('updated_at').nullable()
      table.index(['user_id', 'updated_at'])
    })

    this.schema.createTable('copilot_messages', (table) => {
      table.increments('id')
      table
        .string('conversation_id', 36)
        .notNullable()
        .references('id')
        .inTable('copilot_conversations')
        .onDelete('CASCADE')
      table.string('role', 12).notNullable() // user | assistant
      // Provider-neutral blocks (JSON): text, tool_use, tool_result.
      table.text('content').notNullable()
      // The provider's own assistant content, replayed unchanged on the next
      // turn (thinking blocks must not be edited). Encrypted: it can quote logs.
      table.text('raw').nullable()
      table.string('provider', 40).nullable()
      table.integer('input_tokens').unsigned().nullable()
      table.integer('output_tokens').unsigned().nullable()
      table.timestamp('created_at').notNullable()
      table.index(['conversation_id', 'id'])
    })

    this.schema.createTable('copilot_plans', (table) => {
      table.string('id', 36).primary()
      table
        .string('conversation_id', 36)
        .notNullable()
        .references('id')
        .inTable('copilot_conversations')
        .onDelete('CASCADE')
      table
        .integer('user_id')
        .unsigned()
        .notNullable()
        .references('id')
        .inTable('users')
        .onDelete('CASCADE')
      table.string('operation', 80).notNullable()
      table.text('input').notNullable() // encrypted JSON
      table.string('summary', 500).notNullable()
      table.text('changes').nullable() // JSON: [{label, before, after}]
      table.string('status', 16).notNullable() // pending | approved | rejected | expired
      table.string('operation_id', 36).nullable()
      table.timestamp('created_at').notNullable()
      table.timestamp('decided_at').nullable()
      table.index(['conversation_id', 'created_at'])
    })
  }

  async down() {
    this.schema.dropTable('copilot_plans')
    this.schema.dropTable('copilot_messages')
    this.schema.dropTable('copilot_conversations')
  }
}
