import { BaseSchema } from '@adonisjs/lucid/schema'
import type { Knex } from 'knex'

/**
 * M17 part 3: resellers and white-label. A reseller owns customers and its
 * own packages, all within a pool package the provider sets, and can brand
 * the panel for its people and its customers' people.
 */
export default class extends BaseSchema {
  async up() {
    // SQLite rebuilds a table to add a foreign key, which fails once other rows point at
    // it (customers -> packages), so there the app checks these links instead.
    const fk = this.db.dialect.name === 'postgres'
    const resellerRef = (table: Knex.AlterTableBuilder) => {
      const col = table.uuid('reseller_id').nullable().index()
      if (fk) col.references('id').inTable('resellers')
    }
    this.schema.createTable('resellers', (table) => {
      table.uuid('id').primary()
      table.string('name', 120).notNullable()
      table.string('email', 254).nullable()
      // The pool: one of the provider's packages, for all the reseller's customers together.
      table.uuid('package_id').nullable().references('id').inTable('packages')
      table.string('external_ref', 120).nullable().unique()
      table.string('status', 20).notNullable().defaultTo('active')
      table.timestamp('suspended_at').nullable()
      table.string('suspend_reason', 300).nullable()
      table.string('notes', 1000).nullable()
      // White-label (shown to the reseller's people and its customers' people).
      table.string('brand_name', 60).nullable()
      table.string('brand_color', 7).nullable()
      table.text('brand_logo').nullable()
      table.string('brand_logo_type', 20).nullable()
      table.string('support_email', 254).nullable()
      table.string('support_url', 300).nullable()
      table.timestamp('created_at').notNullable()
      table.timestamp('updated_at').nullable()
    })

    // Servers the provider lets a reseller create projects on.
    this.schema.createTable('reseller_servers', (table) => {
      table.uuid('reseller_id').notNullable().references('id').inTable('resellers')
      // servers.id is a 36-character string, not a uuid column.
      table.string('server_id', 36).notNullable().references('id').inTable('servers')
      table.primary(['reseller_id', 'server_id'])
    })
    // Domains a reseller proved it controls with a DNS TXT record. A verified
    // claim covers the name and every name under it.
    this.schema.createTable('domain_claims', (table) => {
      table.uuid('id').primary()
      table.uuid('reseller_id').notNullable().references('id').inTable('resellers').index()
      table.string('hostname', 253).notNullable()
      table.string('token', 64).notNullable()
      table.timestamp('verified_at').nullable()
      table.timestamp('checked_at').nullable()
      table.string('last_error', 300).nullable()
      table.timestamp('created_at').notNullable()
      table.timestamp('updated_at').nullable()
      table.unique(['reseller_id', 'hostname'])
    })

    // Packages and billing references are unique per owner (provider or reseller).
    // Separate steps, so SQLite drops the index instead of rebuilding the table.
    this.schema.alterTable('packages', (table) => table.dropUnique(['name']))
    this.schema.alterTable('packages', (table) => {
      resellerRef(table)
    })
    this.schema.alterTable('packages', (table) => table.unique(['reseller_id', 'name']))
    this.schema.alterTable('customers', (table) => table.dropUnique(['external_ref']))
    this.schema.alterTable('customers', (table) => {
      resellerRef(table)
      // Suspended because its reseller was, so unsuspending the reseller brings it back.
      table.boolean('suspended_with_reseller').notNullable().defaultTo(false)
    })
    this.schema.alterTable('customers', (table) => table.unique(['reseller_id', 'external_ref']))
    this.schema.alterTable('users', (table) => {
      resellerRef(table)
    })
    this.schema.alterTable('invites', (table) => {
      resellerRef(table)
    })
  }

  async down() {
    this.schema.alterTable('invites', (table) => table.dropColumn('reseller_id'))
    this.schema.alterTable('users', (table) => table.dropColumn('reseller_id'))
    this.schema.alterTable('customers', (table) => {
      table.dropUnique(['reseller_id', 'external_ref'])
      table.dropColumn('suspended_with_reseller')
      table.dropColumn('reseller_id')
      table.unique(['external_ref'])
    })
    this.schema.alterTable('packages', (table) => {
      table.dropUnique(['reseller_id', 'name'])
      table.dropColumn('reseller_id')
      table.unique(['name'])
    })
    this.schema.dropTable('domain_claims')
    this.schema.dropTable('reseller_servers')
    this.schema.dropTable('resellers')
  }
}
