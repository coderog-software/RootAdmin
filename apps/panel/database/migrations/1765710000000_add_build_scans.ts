import { BaseSchema } from '@adonisjs/lucid/schema'

/** M15 part 4: what each build contains, and its last vulnerability check. */
export default class extends BaseSchema {
  async up() {
    this.schema.alterTable('builds', (table) => {
      // JSON from the agent: lockfiles, app packages, OS and OS packages.
      table.text('inventory').nullable()
      // JSON: the last check against OSV (counts and findings).
      table.text('scan').nullable()
      table.timestamp('scanned_at').nullable()
    })
  }

  async down() {
    this.schema.alterTable('builds', (table) => {
      table.dropColumn('inventory')
      table.dropColumn('scan')
      table.dropColumn('scanned_at')
    })
  }
}
