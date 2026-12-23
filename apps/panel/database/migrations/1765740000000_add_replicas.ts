import { BaseSchema } from '@adonisjs/lucid/schema'

/** M16 part 1: several copies of a project's web container, load balanced by Caddy. */
export default class extends BaseSchema {
  async up() {
    this.schema.alterTable('projects', (table) => {
      table.integer('replicas').notNullable().defaultTo(1)
    })
    this.schema.alterTable('deployments', (table) => {
      // JSON [{name, port}] for the copies after the first (which keeps container/port).
      table.text('replicas').nullable()
    })
    // Space-separated list of up to 10 copies (was one address).
    this.schema.alterTable('domains', (table) => {
      table.string('upstream', 400).notNullable().alter()
    })
  }

  async down() {
    this.schema.alterTable('projects', (table) => table.dropColumn('replicas'))
    this.schema.alterTable('deployments', (table) => table.dropColumn('replicas'))
  }
}
