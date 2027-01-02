import { BaseSchema } from '@adonisjs/lucid/schema'

/** M11: metric history, uptime checks, alert channels, rules and history. */
export default class extends BaseSchema {
  async up() {
    // One sample per server per minute, from agent heartbeats. Kept 7 days.
    this.schema.createTable('metric_samples', (table) => {
      table.increments('id')
      table
        .string('server_id', 36)
        .notNullable()
        .references('id')
        .inTable('servers')
        .onDelete('CASCADE')
      table.timestamp('at').notNullable()
      table.float('cpu').nullable()
      table.float('load1').nullable()
      table.float('mem_pct').nullable()
      table.float('disk_pct').nullable()
      // JSON array of { name, cpuPercent, memMb, memPercent }
      table.text('containers').nullable()
      table.index(['server_id', 'at'])
    })

    this.schema.createTable('uptime_checks', (table) => {
      table.string('id', 36).primary()
      table.string('name', 80).notNullable()
      table.string('url', 500).notNullable()
      table.integer('interval_seconds').unsigned().notNullable().defaultTo(60)
      table.boolean('enabled').notNullable().defaultTo(true)
      // unknown | up | down
      table.string('status', 16).notNullable().defaultTo('unknown')
      // Consecutive failures; two in a row mark the check down.
      table.integer('failures').unsigned().notNullable().defaultTo(0)
      table.timestamp('last_checked_at').nullable()
      table.timestamp('last_change_at').nullable()
      table.integer('last_status_code').nullable()
      table.integer('last_latency_ms').nullable()
      table.string('last_error', 500).nullable()
      table.integer('created_by_id').unsigned().nullable()
      table.timestamp('created_at').notNullable()
      table.timestamp('updated_at').nullable()
    })

    this.schema.createTable('uptime_results', (table) => {
      table.increments('id')
      table
        .string('check_id', 36)
        .notNullable()
        .references('id')
        .inTable('uptime_checks')
        .onDelete('CASCADE')
      table.timestamp('at').notNullable()
      table.boolean('ok').notNullable()
      table.integer('status_code').nullable()
      table.integer('latency_ms').nullable()
      table.string('error', 500).nullable()
      table.index(['check_id', 'at'])
    })

    this.schema.createTable('alert_channels', (table) => {
      table.string('id', 36).primary()
      table.string('name', 80).notNullable()
      // slack | discord | webhook
      table.string('kind', 16).notNullable()
      // Encrypted destination URL (it is a secret for Slack and Discord).
      table.text('target').notNullable()
      // Encrypted HMAC key for generic webhooks.
      table.text('secret').nullable()
      table.boolean('enabled').notNullable().defaultTo(true)
      table.timestamp('last_sent_at').nullable()
      table.string('last_error', 500).nullable()
      table.timestamp('created_at').notNullable()
      table.timestamp('updated_at').nullable()
    })

    this.schema.createTable('alert_rules', (table) => {
      table.string('id', 36).primary()
      table.string('name', 80).notNullable()
      // server.offline | server.cpu | server.memory | server.disk | uptime.down | deploy.failed | cron.failed
      table.string('event', 32).notNullable()
      // Only this server; null means every server.
      table
        .string('server_id', 36)
        .nullable()
        .references('id')
        .inTable('servers')
        .onDelete('CASCADE')
      // Percent, for the cpu, memory and disk events.
      table.integer('threshold').unsigned().nullable()
      table
        .string('channel_id', 36)
        .notNullable()
        .references('id')
        .inTable('alert_channels')
        .onDelete('CASCADE')
      table.boolean('enabled').notNullable().defaultTo(true)
      table.timestamp('created_at').notNullable()
      table.timestamp('updated_at').nullable()
    })

    // Whether a rule is firing for a subject (a server or a check), so only changes notify.
    this.schema.createTable('alert_states', (table) => {
      table.increments('id')
      table
        .string('rule_id', 36)
        .notNullable()
        .references('id')
        .inTable('alert_rules')
        .onDelete('CASCADE')
      table.string('subject', 80).notNullable()
      table.boolean('firing').notNullable()
      table.timestamp('changed_at').notNullable()
      table.unique(['rule_id', 'subject'])
    })

    this.schema.createTable('alert_events', (table) => {
      table.increments('id')
      table
        .string('rule_id', 36)
        .nullable()
        .references('id')
        .inTable('alert_rules')
        .onDelete('SET NULL')
      table.string('event', 32).notNullable()
      table.string('subject', 80).notNullable()
      // firing | resolved | test
      table.string('state', 16).notNullable()
      table.string('message', 1000).notNullable()
      table.boolean('delivered').notNullable().defaultTo(false)
      table.string('error', 500).nullable()
      table.timestamp('at').notNullable()
      table.index(['at'])
    })
  }

  async down() {
    for (const t of [
      'alert_events',
      'alert_states',
      'alert_rules',
      'alert_channels',
      'uptime_results',
      'uptime_checks',
      'metric_samples',
    ]) {
      this.schema.dropTable(t)
    }
  }
}
