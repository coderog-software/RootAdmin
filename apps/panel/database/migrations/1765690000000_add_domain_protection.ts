import { BaseSchema } from '@adonisjs/lucid/schema'

/** M15 part 2: request filtering and rate limits per domain, applied at the edge. */
export default class extends BaseSchema {
  async up() {
    this.schema.alterTable('domains', (table) => {
      // JSON: { allowIps, denyIps, blockPaths, maxBodyMb, securityHeaders, rateLimit, banMinutes }
      table.text('protection').nullable()
    })
  }

  async down() {
    this.schema.alterTable('domains', (table) => {
      table.dropColumn('protection')
    })
  }
}
