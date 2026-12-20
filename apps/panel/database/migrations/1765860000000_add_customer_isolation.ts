import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * M19: how a hosting customer is kept apart. 'native': each project as its
 * own Linux user in the customer's systemd slice. 'container': every project
 * builds and runs in Docker, on a private network of the customer's own.
 */
export default class extends BaseSchema {
  async up() {
    this.schema.alterTable('customers', (table) => {
      table.string('isolation', 10).notNullable().defaultTo('native')
    })
  }

  async down() {
    this.schema.alterTable('customers', (table) => {
      table.dropColumn('isolation')
    })
  }
}
