import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * M21 phase 1: email hosting. The panel holds what should exist; the agent
 * writes it to the mail engine on the server. Passwords are not kept here.
 */
export default class extends BaseSchema {
  async up() {
    this.schema.createTable('mail_servers', (table) => {
      table.string('id', 36).primary()
      table
        .string('server_id', 36)
        .notNullable()
        .unique()
        .references('id')
        .inTable('servers')
        .onDelete('CASCADE')
      // The name other mail servers know it by, e.g. mail.example.com.
      table.string('hostname', 253).notNullable().unique()
      // Public address, when it is not the one the agent connects from.
      table.string('address', 45).nullable()
      table.string('status', 20).notNullable()
      table.string('last_error', 1000).nullable()
      // JSON: the last look at the engine, DNS and port 25.
      table.text('checks').nullable()
      // JSON: webmail, sending limits, sender lists and the relay.
      table.text('settings').nullable()
      // The relay's password, encrypted.
      table.text('relay_secret').nullable()
      // JSON: the last look at outgoing mail.
      table.text('queue').nullable()
      table.timestamp('created_at').notNullable()
      table.timestamp('updated_at').nullable()
    })
    this.schema.createTable('mail_domains', (table) => {
      table.string('id', 36).primary()
      table
        .string('mail_server_id', 36)
        .notNullable()
        .references('id')
        .inTable('mail_servers')
        .onDelete('CASCADE')
      table.string('name', 253).notNullable().unique()
      // pending (until its DNS points here), active or disabled.
      table.string('status', 20).notNullable()
      table.string('last_error', 1000).nullable()
      table.string('catch_all_id', 36).nullable()
      table.text('dkim').nullable()
      table.text('checks').nullable()
      // When the panel added its records at the DNS provider.
      table.timestamp('dns_added_at').nullable()
      table.timestamp('created_at').notNullable()
      table.timestamp('updated_at').nullable()
    })
    this.schema.createTable('mailboxes', (table) => {
      table.string('id', 36).primary()
      table
        .string('mail_domain_id', 36)
        .notNullable()
        .references('id')
        .inTable('mail_domains')
        .onDelete('CASCADE')
      table.string('name', 64).notNullable()
      // The name on the server: a deleted mailbox waits under one of its own,
      // so its address is free again.
      table.string('engine_name', 64).notNullable()
      table.string('display_name', 120).nullable()
      table.integer('quota_mb').nullable()
      // active, disabled, paused (sent too much) or deleted (kept for a while).
      table.string('status', 20).notNullable()
      // Whether the server has it. Without that it needs a password first.
      table.boolean('on_server').notNullable().defaultTo(false)
      table.bigInteger('used_bytes').nullable()
      // JSON: why the server paused it.
      table.string('paused', 500).nullable()
      // Addresses mail is passed on to, separated by spaces.
      table.text('forward_to').nullable()
      table.boolean('forward_keep').notNullable().defaultTo(true)
      // The project that sends with it.
      table
        .string('project_id', 36)
        .nullable()
        .references('id')
        .inTable('projects')
        .onDelete('SET NULL')
      table.timestamp('deleted_at').nullable()
      table.timestamp('created_at').notNullable()
      table.timestamp('updated_at').nullable()
      table.unique(['mail_domain_id', 'engine_name'])
    })
    this.schema.createTable('mail_aliases', (table) => {
      table.string('id', 36).primary()
      table
        .string('mail_domain_id', 36)
        .notNullable()
        .references('id')
        .inTable('mail_domains')
        .onDelete('CASCADE')
      table
        .string('mailbox_id', 36)
        .notNullable()
        .references('id')
        .inTable('mailboxes')
        .onDelete('CASCADE')
      table.string('name', 64).notNullable()
      table.timestamp('created_at').notNullable()
      table.timestamp('updated_at').nullable()
      table.unique(['mail_domain_id', 'name'])
    })
  }

  async down() {
    this.schema.dropTable('mail_aliases')
    this.schema.dropTable('mailboxes')
    this.schema.dropTable('mail_domains')
    this.schema.dropTable('mail_servers')
  }
}
