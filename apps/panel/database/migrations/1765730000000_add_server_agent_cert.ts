import { BaseSchema } from '@adonisjs/lucid/schema'

/** M15 part 6: the agent's client certificate, pinned by its public key (sha256 of SPKI). */
export default class extends BaseSchema {
  async up() {
    this.schema.alterTable('servers', (table) => {
      table.string('agent_cert_pin', 64).nullable()
      table.timestamp('agent_cert_expires_at').nullable()
    })
  }

  async down() {
    this.schema.alterTable('servers', (table) => {
      table.dropColumn('agent_cert_pin')
      table.dropColumn('agent_cert_expires_at')
    })
  }
}
