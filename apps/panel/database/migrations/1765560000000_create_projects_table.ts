import { BaseSchema } from '@adonisjs/lucid/schema'

/** M7: projects (a Git repo + branch built on one server) and their builds. */
export default class extends BaseSchema {
  async up() {
    this.schema.createTable('projects', (table) => {
      table.string('id', 36).primary()
      table.string('name', 80).notNullable()
      // URL-safe, unique. Used for image names: rootadmin/<slug>:<sha>
      table.string('slug', 40).notNullable().unique()
      table.string('repo_url', 300).notNullable()
      table.string('branch', 200).notNullable()
      // Sub-directory of the repo to build ('' = root)
      table.string('root_dir', 200).notNullable().defaultTo('')
      table
        .string('server_id', 36)
        .notNullable()
        .references('id')
        .inTable('servers')
        .onDelete('CASCADE')
      // Encrypted with APP_KEY. Verifies push webhooks (HMAC or GitLab token).
      table.text('webhook_secret').notNullable()
      // Encrypted with APP_KEY. Optional read-only token for private repos.
      table.text('git_token').nullable()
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

    this.schema.createTable('builds', (table) => {
      table.string('id', 36).primary()
      table
        .string('project_id', 36)
        .notNullable()
        .references('id')
        .inTable('projects')
        .onDelete('CASCADE')
      table.integer('number').unsigned().notNullable()
      // queued | running | succeeded | failed
      table.string('status', 16).notNullable()
      // manual | webhook
      table.string('trigger', 16).notNullable()
      table.string('branch', 200).notNullable()
      table.string('commit_sha', 64).nullable()
      table.string('commit_message', 300).nullable()
      table.string('framework', 40).nullable()
      table.string('image', 200).nullable()
      table.text('error').nullable()
      table.string('operation_id', 36).nullable().index()
      table
        .integer('triggered_by_id')
        .unsigned()
        .nullable()
        .references('id')
        .inTable('users')
        .onDelete('SET NULL')
      table.timestamp('started_at').nullable()
      table.timestamp('finished_at').nullable()
      table.timestamp('created_at').notNullable()
      table.timestamp('updated_at').nullable()
      table.unique(['project_id', 'number'])
    })

    // Live output streamed by the agent while a job runs (capped).
    this.schema.alterTable('server_jobs', (table) => {
      table.text('log').nullable()
    })
  }

  async down() {
    this.schema.alterTable('server_jobs', (table) => {
      table.dropColumn('log')
    })
    this.schema.dropTable('builds')
    this.schema.dropTable('projects')
  }
}
