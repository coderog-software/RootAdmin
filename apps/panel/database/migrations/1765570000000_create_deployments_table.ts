import { BaseSchema } from '@adonisjs/lucid/schema'

/** M8: deployments (a build running as a container), environments and env vars. */
export default class extends BaseSchema {
  async up() {
    this.schema.alterTable('projects', (table) => {
      // Port the app listens on inside its container. Null = from the framework.
      table.integer('container_port').unsigned().nullable()
      // e.g. app.example.com, served by Caddy with automatic HTTPS
      table.string('production_domain', 253).nullable()
      // e.g. preview.example.com -> <branch>.preview.example.com (wildcard DNS)
      table.string('preview_domain', 253).nullable()
      // Deploy every successful build of the production branch.
      table.boolean('auto_deploy').notNullable().defaultTo(true)
    })

    this.schema.alterTable('domains', (table) => {
      // Set when the domain is managed by a project's deployments.
      table
        .string('project_id', 36)
        .nullable()
        .references('id')
        .inTable('projects')
        .onDelete('CASCADE')
    })

    this.schema.createTable('deployments', (table) => {
      table.string('id', 36).primary()
      table
        .string('project_id', 36)
        .notNullable()
        .references('id')
        .inTable('projects')
        .onDelete('CASCADE')
      table
        .string('build_id', 36)
        .notNullable()
        .references('id')
        .inTable('builds')
        .onDelete('CASCADE')
      table.string('server_id', 36).notNullable()
      table.integer('number').unsigned().notNullable()
      // production | preview
      table.string('environment', 16).notNullable()
      table.string('branch', 200).notNullable()
      // deploying | active | failed | superseded | stopped
      table.string('status', 16).notNullable()
      table.string('container', 80).notNullable()
      table.integer('port').unsigned().notNullable()
      table.string('hostname', 253).nullable()
      table.text('error').nullable()
      table.string('operation_id', 36).nullable().index()
      table
        .integer('created_by_id')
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
      table.index(['server_id', 'status'])
    })

    this.schema.createTable('env_vars', (table) => {
      table.increments('id')
      table
        .string('project_id', 36)
        .notNullable()
        .references('id')
        .inTable('projects')
        .onDelete('CASCADE')
      // production | preview
      table.string('environment', 16).notNullable()
      table.string('key', 128).notNullable()
      // Encrypted with APP_KEY
      table.text('value').notNullable()
      table.timestamp('created_at').notNullable()
      table.timestamp('updated_at').nullable()
      table.unique(['project_id', 'environment', 'key'])
    })
  }

  async down() {
    this.schema.dropTable('env_vars')
    this.schema.dropTable('deployments')
    this.schema.alterTable('domains', (table) => {
      table.dropColumn('project_id')
    })
    this.schema.alterTable('projects', (table) => {
      table.dropColumn('container_port')
      table.dropColumn('production_domain')
      table.dropColumn('preview_domain')
      table.dropColumn('auto_deploy')
    })
  }
}
