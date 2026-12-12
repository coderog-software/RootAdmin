import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { DateTime } from 'luxon'
import { beforeCreate } from '@adonisjs/lucid/orm'
import { ServerSchema } from '#database/schema'
import { sha256 } from '#services/canonical'

/** Seen within this window = online. Agents heartbeat every 30 seconds. */
export const ONLINE_WINDOW_SECONDS = 90
const TOKEN_PREFIX = 'ras_'

export default class Server extends ServerSchema {
  static table = 'servers'
  static selfAssignPrimaryKey = true

  @beforeCreate()
  static assignId(server: Server) {
    server.id ??= randomUUID()
  }

  get status(): 'pending' | 'online' | 'offline' | 'disabled' {
    if (this.disabledAt) return 'disabled'
    if (!this.enrolledAt) return 'pending'
    const seen = this.lastSeenAt
    return seen && DateTime.now().diff(seen, 'seconds').seconds < ONLINE_WINDOW_SECONDS
      ? 'online'
      : 'offline'
  }

  /** New one-time enrollment code, valid for 24 hours. Returns the plain code once. */
  issueEnrollCode(): string {
    const code = `rae_${randomBytes(24).toString('base64url')}`
    this.enrollCodeHash = sha256(code)
    this.enrollExpiresAt = DateTime.now().plus({ hours: 24 })
    return code
  }

  static async findByEnrollCode(code: string) {
    if (!code.startsWith('rae_') || code.length > 100) return null
    return Server.query()
      .where('enroll_code_hash', sha256(code))
      .where('enroll_expires_at', '>', DateTime.now().toSQL({ includeOffset: false })!)
      .whereNull('disabled_at')
      .first()
  }

  /** Issue the agent's credential (replaces any previous one). Returns the plain token once. */
  issueAgentToken(): string {
    const secret = randomBytes(32).toString('base64url')
    this.tokenHash = sha256(secret)
    return `${TOKEN_PREFIX}${this.id}.${secret}`
  }

  /** Resolve a bearer token to its server, in constant time for the secret. */
  static async findByAgentToken(token: string) {
    if (!token.startsWith(TOKEN_PREFIX) || token.length > 200) return null
    const [id, secret] = token.slice(TOKEN_PREFIX.length).split('.', 2)
    if (!id || !secret || !/^[0-9a-f-]{36}$/.test(id)) return null
    const server = await Server.find(id)
    if (!server?.tokenHash || server.disabledAt) return null
    const a = Buffer.from(sha256(secret), 'hex')
    const b = Buffer.from(server.tokenHash, 'hex')
    return a.length === b.length && timingSafeEqual(a, b) ? server : null
  }
}
