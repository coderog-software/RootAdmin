import { randomBytes } from 'node:crypto'
import hash from '@adonisjs/core/services/hash'
import encryption from '@adonisjs/core/services/encryption'
import type User from '#models/user'
import { verifyTotp } from '#services/totp'

/** Two-factor helpers: encrypted TOTP secret, replay protection, recovery codes. */
export default class MfaService {
  static encryptSecret(secret: string) {
    return encryption.encrypt(secret)
  }

  static decryptSecret(user: User): string | null {
    return user.mfaSecret ? encryption.decrypt<string>(user.mfaSecret) : null
  }

  /** 10 recovery codes like `k7f3-9x2q-m4tw`. Returns plain codes and their hashes. */
  static async makeRecoveryCodes() {
    const codes = Array.from({ length: 10 }, () =>
      randomBytes(9)
        .toString('base64url')
        .toLowerCase()
        .replace(/[^a-z0-9]/g, '')
        .padEnd(12, '0')
        .slice(0, 12)
        .match(/.{4}/g)!
        .join('-')
    )
    const hashes = await Promise.all(codes.map((c) => hash.make(c)))
    return { codes, stored: JSON.stringify(hashes) }
  }

  /**
   * Accepts a TOTP code (once per time step) or an unused recovery code
   * (which is then consumed). Saves the user on success.
   */
  static async verify(user: User, input: string): Promise<boolean> {
    const secret = this.decryptSecret(user)
    if (!secret) return false

    const step = verifyTotp(secret, input)
    if (step !== null) {
      if (user.mfaLastStep !== null && step <= Number(user.mfaLastStep)) return false
      user.mfaLastStep = step
      await user.save()
      return true
    }

    const code = input.trim().toLowerCase()
    if (!/^[a-z0-9]{4}-[a-z0-9]{4}-[a-z0-9]{4}$/.test(code)) return false
    const hashes: string[] = JSON.parse(user.mfaRecoveryCodes ?? '[]')
    for (const [i, h] of hashes.entries()) {
      if (await hash.verify(h, code)) {
        hashes.splice(i, 1)
        user.mfaRecoveryCodes = JSON.stringify(hashes)
        await user.save()
        return true
      }
    }
    return false
  }
}
