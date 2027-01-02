import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * M16: shared state for several panel processes. rate_limits backs the
 * database limiter store (LIMITER_STORE=database); panel_leases lets one
 * process at a time run the scheduler.
 */
export default class extends BaseSchema {
  async up() {
    this.schema.createTable('rate_limits', (table) => {
      table.string('key', 255).notNullable().primary()
      table.integer('points', 9).notNullable().defaultTo(0)
      table.bigint('expire').unsigned()
    })
    this.schema.createTable('panel_leases', (table) => {
      table.string('name', 40).primary()
      table.string('holder', 80).notNullable()
      table.timestamp('expires_at').notNullable()
    })
  }

  async down() {
    this.schema.dropTable('panel_leases')
    this.schema.dropTable('rate_limits')
  }
}
