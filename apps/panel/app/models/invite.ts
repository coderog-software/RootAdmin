import { createHash, randomBytes } from 'node:crypto'
import { DateTime } from 'luxon'
import { InviteSchema } from '#database/schema'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'

export default class Invite extends InviteSchema {
  static hashToken(token: string) {
    return createHash('sha256').update(token).digest('hex')
  }

  /** Creates an invite valid for 7 days and returns it with its one-time token. */
  static async issue(
    email: string,
    role: string,
    invitedById: number,
    owner: { customerId?: string | null; resellerId?: string | null } = {}
  ) {
    const token = randomBytes(32).toString('base64url')
    const invite = await Invite.create({
      email,
      role,
      invitedById,
      customerId: owner.customerId ?? null,
      resellerId: owner.resellerId ?? null,
      tokenHash: Invite.hashToken(token),
      expiresAt: DateTime.now().plus({ days: 7 }),
    })
    return { invite, token }
  }

  static findUsable(token: string, client?: TransactionClientContract) {
    return Invite.query(client ? { client } : {})
      .where('token_hash', Invite.hashToken(token))
      .whereNull('accepted_at')
      .where('expires_at', '>', DateTime.now().toSQL()!)
      .first()
  }

  get isPending() {
    return this.acceptedAt === null && this.expiresAt > DateTime.now()
  }
}
