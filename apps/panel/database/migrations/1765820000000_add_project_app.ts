import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * M18 part 2: a project can run a catalogue app (an allow-listed image on the
 * agent) instead of code built from Git. Apps keep data in named volumes.
 */
export default class extends BaseSchema {
  async up() {
    this.schema.alterTable('projects', (table) => {
      table.string('app', 40).nullable()
    })
  }

  async down() {
    this.schema.alterTable('projects', (table) => table.dropColumn('app'))
  }
}
