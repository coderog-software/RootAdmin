import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * M17 part 1: hosting customers and packages. A package caps what a
 * customer's projects and add-ons may use; null means no limit.
 */
export default class extends BaseSchema {
  async up() {
    this.schema.createTable('packages', (table) => {
      table.uuid('id').primary()
      table.string('name', 80).notNullable().unique()
      table.string('description', 300).nullable()
      table.integer('max_projects').nullable()
      table.integer('max_copies').nullable()
      table.integer('max_previews').nullable()
      table.integer('max_addons').nullable()
      table.integer('max_memory_mb').nullable()
      table.decimal('max_cpus', 6, 2).nullable()
      // Limits each new project and add-on gets, so the totals mean something.
      table.integer('copy_memory_mb').notNullable().defaultTo(512)
      table.decimal('copy_cpus', 6, 2).notNullable().defaultTo(1)
      table.timestamp('created_at').notNullable()
      table.timestamp('updated_at').nullable()
    })
    this.schema.createTable('customers', (table) => {
      table.uuid('id').primary()
      table.string('name', 120).notNullable()
      table.string('email', 254).nullable()
      table.uuid('package_id').notNullable().references('id').inTable('packages')
      // The billing system's id for this service (e.g. a WHMCS service id).
      table.string('external_ref', 120).nullable().unique()
      table.string('status', 20).notNullable().defaultTo('active')
      table.timestamp('suspended_at').nullable()
      table.string('suspend_reason', 300).nullable()
      table.string('notes', 1000).nullable()
      table.timestamp('created_at').notNullable()
      table.timestamp('updated_at').nullable()
    })
    this.schema.alterTable('projects', (table) => {
      table.uuid('customer_id').nullable().references('id').inTable('customers').index()
    })
    this.schema.alterTable('addons', (table) => {
      table.uuid('customer_id').nullable().references('id').inTable('customers').index()
    })
  }

  async down() {
    this.schema.alterTable('addons', (table) => table.dropColumn('customer_id'))
    this.schema.alterTable('projects', (table) => table.dropColumn('customer_id'))
    this.schema.dropTable('customers')
    this.schema.dropTable('packages')
  }
}
