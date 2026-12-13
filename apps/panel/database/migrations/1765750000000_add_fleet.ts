import { BaseSchema } from '@adonisjs/lucid/schema'

/** M16 part 2: the WireGuard mesh between servers, and projects on several servers. */
export default class extends BaseSchema {
  async up() {
    this.schema.alterTable('servers', (table) => {
      table.string('mesh_ip', 15).nullable().unique()
      table.integer('mesh_port').nullable()
      table.string('mesh_public_key', 64).nullable()
      // Where peers reach this server's WireGuard, ip:port. Default: the address it connects from.
      table.string('mesh_endpoint', 64).nullable()
      table.timestamp('mesh_joined_at').nullable()
    })
    this.schema.alterTable('projects', (table) => {
      // JSON array of extra server ids that also run production copies.
      table.text('nodes').nullable()
    })
  }

  async down() {
    this.schema.alterTable('servers', (table) => {
      table.dropUnique(['mesh_ip'])
      for (const c of [
        'mesh_ip',
        'mesh_port',
        'mesh_public_key',
        'mesh_endpoint',
        'mesh_joined_at',
      ]) {
        table.dropColumn(c)
      }
    })
    this.schema.alterTable('projects', (table) => table.dropColumn('nodes'))
  }
}
