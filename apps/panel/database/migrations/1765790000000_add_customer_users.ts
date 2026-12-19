import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * M17 part 2: customer sign-in. A user with a customer_id is a customer's
 * person: role "customer", only the portal, only that customer's projects.
 */
export default class extends BaseSchema {
  async up() {
    this.schema.alterTable('users', (table) => {
      table.uuid('customer_id').nullable().references('id').inTable('customers').index()
    })
    this.schema.alterTable('invites', (table) => {
      table.uuid('customer_id').nullable().references('id').inTable('customers')
    })
  }

  async down() {
    this.schema.alterTable('invites', (table) => table.dropColumn('customer_id'))
    this.schema.alterTable('users', (table) => table.dropColumn('customer_id'))
  }
}
