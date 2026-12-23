import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * M19: a project whose runtime is 'compose' runs its repository's own
 * Docker Compose file. composeFile names it ('' or null: compose.yaml and
 * the usual names), composeService is the service that gets web traffic.
 */
export default class extends BaseSchema {
  async up() {
    this.schema.alterTable('projects', (table) => {
      table.string('compose_file', 200).nullable()
      table.string('compose_service', 63).nullable()
    })
  }

  async down() {
    this.schema.alterTable('projects', (table) => {
      table.dropColumn('compose_file')
      table.dropColumn('compose_service')
    })
  }
}
