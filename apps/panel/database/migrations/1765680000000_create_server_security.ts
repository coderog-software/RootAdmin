import { BaseSchema } from '@adonisjs/lucid/schema'

/** M15 part 1: the latest security scan and the managed firewall rules per server. */
export default class extends BaseSchema {
  async up() {
    this.schema.createTable('server_security', (table) => {
      table
        .string('server_id', 36)
        .primary()
        .references('id')
        .inTable('servers')
        .onDelete('CASCADE')
      // JSON: the agent's last security.scan report.
      table.text('report').nullable()
      // JSON: findings the panel derived from it.
      table.text('findings').notNullable().defaultTo('[]')
      table.integer('score').nullable()
      table.timestamp('scanned_at').nullable()
      // JSON: [{ port, proto, from, action }] last applied by the panel.
      table.text('firewall_rules').notNullable().defaultTo('[]')
      table.timestamp('firewall_applied_at').nullable()
      table.timestamp('updated_at').nullable()
    })
  }

  async down() {
    this.schema.dropTable('server_security')
  }
}
