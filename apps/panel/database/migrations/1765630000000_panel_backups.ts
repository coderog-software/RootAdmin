import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * M12 part 2: the panel backs up its own database. Such backups and their
 * schedules belong to no add-on and run on no server.
 */
export default class extends BaseSchema {
  async up() {
    this.schema.alterTable('backups', (table) => {
      table.string('server_id', 36).nullable().alter()
    })
    this.schema.alterTable('backup_schedules', (table) => {
      table.string('addon_id', 36).nullable().alter()
    })
  }

  async down() {
    this.defer(async (db) => {
      await db.from('backup_schedules').whereNull('addon_id').delete()
      await db.from('backups').whereNull('server_id').delete()
    })
    this.schema.alterTable('backups', (table) => {
      table.string('server_id', 36).notNullable().alter()
    })
    this.schema.alterTable('backup_schedules', (table) => {
      table.string('addon_id', 36).notNullable().alter()
    })
  }
}
