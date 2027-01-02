import { BaseSchema } from '@adonisjs/lucid/schema'

/** M14 part 2: runbooks (steps of operations) and their runs. */
export default class extends BaseSchema {
  async up() {
    this.schema.createTable('runbooks', (table) => {
      table.string('id', 36).primary()
      table.string('name', 80).notNullable()
      table.string('description', 280).nullable()
      // Who the steps run as: the admin who saved it, or an AI agent.
      table
        .integer('run_as_id')
        .unsigned()
        .notNullable()
        .references('id')
        .inTable('users')
        .onDelete('CASCADE')
      // JSON: [{ operation, input }]
      table.text('steps').notNullable()
      // manual | schedule | alert
      table.string('trigger', 16).notNullable().defaultTo('manual')
      table.string('schedule', 100).nullable()
      table
        .string('alert_rule_id', 36)
        .nullable()
        .references('id')
        .inTable('alert_rules')
        .onDelete('SET NULL')
      table.integer('cooldown_minutes').notNullable().defaultTo(15)
      table.boolean('enabled').notNullable().defaultTo(true)
      table.timestamp('last_run_at').nullable()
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
    this.schema.createTable('runbook_runs', (table) => {
      table.string('id', 36).primary()
      table
        .string('runbook_id', 36)
        .notNullable()
        .references('id')
        .inTable('runbooks')
        .onDelete('CASCADE')
      // manual | schedule | alert
      table.string('trigger', 16).notNullable()
      // JSON: what started it (alert subject and message, or who ran it)
      table.text('context').nullable()
      // running | waiting | succeeded | failed
      table.string('status', 16).notNullable()
      table.integer('step').notNullable().defaultTo(0)
      // JSON: operation id per step started so far
      table.text('operation_ids').notNullable().defaultTo('[]')
      table.text('error').nullable()
      table.timestamp('started_at').notNullable()
      table.timestamp('finished_at').nullable()
      table.index(['runbook_id', 'started_at'])
      table.index(['status'])
    })
  }

  async down() {
    this.schema.dropTable('runbook_runs')
    this.schema.dropTable('runbooks')
  }
}
