import { BaseSchema } from '@adonisjs/lucid/schema'

/** M9: runtime settings, worker processes and cron jobs. */
export default class extends BaseSchema {
  async up() {
    this.schema.alterTable('projects', (table) => {
      // GET this path must answer 2xx/3xx before a deploy takes traffic. Null = TCP check.
      table.string('health_path', 200).nullable()
      // Resource limits per container. Null = no limit.
      table.integer('memory_mb').unsigned().nullable()
      table.decimal('cpus', 6, 2).nullable()
    })

    this.schema.alterTable('deployments', (table) => {
      // JSON array of worker container names started with this deployment.
      table.text('workers').nullable()
    })

    // Extra long-running processes from the same image (queue workers...). Production only.
    this.schema.createTable('processes', (table) => {
      table.increments('id')
      table
        .string('project_id', 36)
        .notNullable()
        .references('id')
        .inTable('projects')
        .onDelete('CASCADE')
      table.string('name', 20).notNullable()
      // JSON argv, no shell
      table.text('command').notNullable()
      table.timestamp('created_at').notNullable()
      table.timestamp('updated_at').nullable()
      table.unique(['project_id', 'name'])
    })

    // Scheduled commands, run in a fresh container from the live production image.
    this.schema.createTable('cron_jobs', (table) => {
      table.increments('id')
      table
        .string('project_id', 36)
        .notNullable()
        .references('id')
        .inTable('projects')
        .onDelete('CASCADE')
      table.string('name', 40).notNullable()
      // Five-field cron expression, UTC
      table.string('schedule', 100).notNullable()
      table.text('command').notNullable()
      table.integer('timeout_seconds').unsigned().notNullable().defaultTo(600)
      table.boolean('enabled').notNullable().defaultTo(true)
      table.timestamp('last_run_at').nullable()
      // succeeded | failed | running
      table.string('last_status', 16).nullable()
      table.string('last_operation_id', 36).nullable()
      table.timestamp('created_at').notNullable()
      table.timestamp('updated_at').nullable()
      table.unique(['project_id', 'name'])
    })
  }

  async down() {
    this.schema.dropTable('cron_jobs')
    this.schema.dropTable('processes')
    this.schema.alterTable('deployments', (table) => {
      table.dropColumn('workers')
    })
    this.schema.alterTable('projects', (table) => {
      table.dropColumn('health_path')
      table.dropColumn('memory_mb')
      table.dropColumn('cpus')
    })
  }
}
