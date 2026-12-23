import { BaseCommand, flags } from '@adonisjs/core/ace'
import type { CommandOptions } from '@adonisjs/core/types/ace'

/**
 * Adds a server and prints its one-time enroll code (valid 24 hours), like
 * Servers > Add a server. The installer uses it to enroll the panel's own
 * server. Only the code is printed, so scripts can read it from stdout.
 */
export default class ServerAdd extends BaseCommand {
  static commandName = 'server:add'
  static description = 'Add a server and print its one-time enroll code'
  static options: CommandOptions = { startApp: true }

  @flags.string({ description: 'Server name, e.g. the host name', required: true })
  declare name: string

  async run() {
    const { default: Server } = await import('#models/server')
    const { AuditLog } = await import('#services/audit_log')
    const name = this.name.trim()
    if (name.length < 1 || name.length > 80) {
      this.logger.error('Name must be 1 to 80 characters')
      this.exitCode = 1
      return
    }
    const server = new Server()
    server.merge({ name })
    const code = server.issueEnrollCode()
    await server.save()
    await AuditLog.record({
      actor: { id: null, kind: 'system', name: 'console', role: 'owner', via: 'cli', ip: null },
      action: 'server.created',
      outcome: 'success',
      target: `server:${server.id}`,
      meta: { name, via: 'ace server:add' },
    })
    this.logger.log(code)
  }
}
