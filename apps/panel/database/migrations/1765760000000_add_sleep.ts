import { BaseSchema } from '@adonisjs/lucid/schema'

/** M16 part 3: scale to zero. Idle deployments sleep; a request wakes them. */
export default class extends BaseSchema {
  async up() {
    this.schema.alterTable('projects', (table) => {
      // Minutes without requests before a deployment sleeps; null = never.
      table.integer('sleep_after_minutes').nullable()
    })
    this.schema.alterTable('deployments', (table) => {
      table.timestamp('sleeping_at').nullable()
      table.timestamp('woken_at').nullable()
      table.timestamp('wake_requested_at').nullable()
    })
  }

  async down() {
    this.schema.alterTable('projects', (table) => table.dropColumn('sleep_after_minutes'))
    this.schema.alterTable('deployments', (table) => {
      for (const c of ['sleeping_at', 'woken_at', 'wake_requested_at']) table.dropColumn(c)
    })
  }
}
