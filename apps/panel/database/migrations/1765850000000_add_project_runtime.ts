import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * M19: how a project builds and runs. 'auto' builds natively (no Docker)
 * when the server can, and uses Docker for what needs it; 'native' and
 * 'docker' force one.
 */
export default class extends BaseSchema {
  async up() {
    this.schema.alterTable('projects', (table) => {
      table.string('runtime', 10).notNullable().defaultTo('auto')
    })
  }

  async down() {
    this.schema.alterTable('projects', (table) => {
      table.dropColumn('runtime')
    })
  }
}
