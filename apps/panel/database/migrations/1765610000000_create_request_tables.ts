import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * M11 part 2: request stats and privacy-first analytics from the edge's
 * access log. The agent sends per-minute counts; no raw IP addresses or
 * query strings are ever stored.
 */
export default class extends BaseSchema {
  async up() {
    // One row per host per minute. Kept 30 days.
    this.schema.createTable('request_stats', (table) => {
      table.increments('id')
      table
        .string('server_id', 36)
        .notNullable()
        .references('id')
        .inTable('servers')
        .onDelete('CASCADE')
      table.string('project_id', 36).nullable().index()
      table.string('host', 253).notNullable()
      table.timestamp('at').notNullable()
      table.integer('requests').unsigned().notNullable().defaultTo(0)
      table.integer('s2xx').unsigned().notNullable().defaultTo(0)
      table.integer('s3xx').unsigned().notNullable().defaultTo(0)
      table.integer('s4xx').unsigned().notNullable().defaultTo(0)
      table.integer('s5xx').unsigned().notNullable().defaultTo(0)
      table.bigInteger('bytes').unsigned().notNullable().defaultTo(0)
      table.bigInteger('total_ms').unsigned().notNullable().defaultTo(0)
      table.integer('max_ms').unsigned().notNullable().defaultTo(0)
      table.integer('pageviews').unsigned().notNullable().defaultTo(0)
      // New unique visitors that UTC day, so a day's rows add up to its uniques.
      table.integer('visitors').unsigned().notNullable().defaultTo(0)
      table.unique(['server_id', 'host', 'at'])
      table.index(['project_id', 'at'])
    })

    // Top pages and referrer sites per host per UTC day. Kept 30 days.
    this.schema.createTable('request_tops', (table) => {
      table.increments('id')
      table.string('project_id', 36).nullable()
      table.string('host', 253).notNullable()
      table.string('day', 10).notNullable()
      // path | referrer
      table.string('kind', 10).notNullable()
      table.string('value', 300).notNullable()
      table.integer('count').unsigned().notNullable().defaultTo(0)
      table.unique(['host', 'day', 'kind', 'value'])
      table.index(['project_id', 'day'])
    })

    // A few sampled requests per minute (errors first). Kept 3 days.
    this.schema.createTable('request_samples', (table) => {
      table.increments('id')
      table
        .string('server_id', 36)
        .notNullable()
        .references('id')
        .inTable('servers')
        .onDelete('CASCADE')
      table.string('project_id', 36).nullable()
      table.string('host', 253).notNullable()
      table.timestamp('at').notNullable()
      table.string('method', 10).notNullable()
      table.string('path', 300).notNullable()
      table.integer('status').notNullable()
      table.integer('duration_ms').unsigned().notNullable()
      table.bigInteger('bytes').unsigned().notNullable()
      // The client's network (/24 or /48), never the full address.
      table.string('network', 50).nullable()
      table.string('user_agent', 200).nullable()
      table.index(['project_id', 'at'])
      table.index(['at'])
    })
  }

  async down() {
    this.schema.dropTable('request_samples')
    this.schema.dropTable('request_tops')
    this.schema.dropTable('request_stats')
  }
}
