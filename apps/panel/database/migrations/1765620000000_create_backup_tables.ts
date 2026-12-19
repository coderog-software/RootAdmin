import { BaseSchema } from '@adonisjs/lucid/schema'

/** M12: backup targets, schedules and the backups themselves. */
export default class extends BaseSchema {
  async up() {
    // Where backups go: an S3-compatible bucket, or the add-on's own server disk.
    this.schema.createTable('backup_targets', (table) => {
      table.string('id', 36).primary()
      table.string('name', 80).notNullable()
      // s3 | local
      table.string('kind', 10).notNullable()
      table.string('endpoint', 300).nullable()
      table.string('region', 40).nullable()
      table.string('bucket', 63).nullable()
      table.string('prefix', 200).notNullable().defaultTo('')
      table.string('access_key', 128).nullable()
      // Encrypted with APP_KEY.
      table.text('secret').nullable()
      // The 32-byte key every backup to this target is encrypted with (encrypted with APP_KEY).
      table.text('encryption_key').notNullable()
      table.timestamp('last_tested_at').nullable()
      table.string('last_error', 500).nullable()
      table.integer('created_by_id').unsigned().nullable()
      table.timestamp('created_at').notNullable()
      table.timestamp('updated_at').nullable()
    })

    this.schema.createTable('backup_schedules', (table) => {
      table.string('id', 36).primary()
      table
        .string('addon_id', 36)
        .notNullable()
        .references('id')
        .inTable('addons')
        .onDelete('CASCADE')
      table
        .string('target_id', 36)
        .notNullable()
        .references('id')
        .inTable('backup_targets')
        .onDelete('CASCADE')
      // Five-field cron, in UTC.
      table.string('schedule', 100).notNullable()
      // Scheduled backups kept; older ones are deleted after a new one succeeds.
      table.integer('keep').unsigned().notNullable().defaultTo(7)
      table.boolean('enabled').notNullable().defaultTo(true)
      table.timestamp('last_run_at').nullable()
      table.string('last_operation_id', 36).nullable()
      table.integer('created_by_id').unsigned().nullable()
      table.timestamp('created_at').notNullable()
      table.timestamp('updated_at').nullable()
      table.unique(['addon_id', 'target_id'])
    })

    this.schema.createTable('backups', (table) => {
      table.string('id', 36).primary()
      // Kept when the add-on is deleted, so its backups can still be found.
      table
        .string('addon_id', 36)
        .nullable()
        .references('id')
        .inTable('addons')
        .onDelete('SET NULL')
      table
        .string('target_id', 36)
        .notNullable()
        .references('id')
        .inTable('backup_targets')
        .onDelete('CASCADE')
      table.string('schedule_id', 36).nullable()
      table.string('server_id', 36).notNullable()
      table.string('addon_name', 80).notNullable()
      table.string('addon_kind', 20).notNullable()
      table.string('object', 300).notNullable()
      // running | succeeded | failed | deleted
      table.string('status', 16).notNullable()
      // manual | schedule
      table.string('trigger', 16).notNullable()
      table.bigInteger('size_bytes').nullable()
      table.bigInteger('dump_bytes').nullable()
      table.string('sha256', 64).nullable()
      table.string('error', 1000).nullable()
      table.string('operation_id', 36).nullable()
      table.timestamp('created_at').notNullable()
      table.timestamp('finished_at').nullable()
      table.index(['addon_id', 'created_at'])
      table.index(['target_id', 'status'])
    })
  }

  async down() {
    this.schema.dropTable('backups')
    this.schema.dropTable('backup_schedules')
    this.schema.dropTable('backup_targets')
  }
}
