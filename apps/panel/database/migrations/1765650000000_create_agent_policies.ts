import { BaseSchema } from '@adonisjs/lucid/schema'

/** M14: what each AI agent may do on its own. */
export default class extends BaseSchema {
  async up() {
    this.schema.createTable('agent_policies', (table) => {
      table
        .integer('user_id')
        .unsigned()
        .primary()
        .references('id')
        .inTable('users')
        .onDelete('CASCADE')
      // JSON array of operation names; null means anything its role and token scopes allow.
      table.text('operations').nullable()
      // Highest risk that runs without a person approving: none | low | medium | high.
      table.string('auto_run_max_risk', 10).notNullable().defaultTo('medium')
      // Operations it may request per rolling 24 hours; null means no limit.
      table.integer('daily_limit').nullable()
      table.timestamp('updated_at').nullable()
    })
    this.schema.alterTable('operations', (table) => {
      table.index(['actor_id', 'created_at'])
    })
  }

  async down() {
    this.schema.alterTable('operations', (table) => {
      table.dropIndex(['actor_id', 'created_at'])
    })
    this.schema.dropTable('agent_policies')
  }
}
