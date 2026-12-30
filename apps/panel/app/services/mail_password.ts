import { createHmac, scrypt } from 'node:crypto'
import { promisify } from 'node:util'
import env from '#start/env'

const run = promisify(scrypt) as (
  password: string,
  salt: Buffer,
  length: number,
  options: { N: number; r: number; p: number }
) => Promise<Buffer>
const b64 = (b: Buffer) => b.toString('base64').replace(/=+$/, '')

/** What hashMailPassword returns; the agent takes nothing else. */
export const MAIL_HASH = /^\$scrypt\$ln=14,r=8,p=2\$[A-Za-z0-9+/]{22}\$[A-Za-z0-9+/]{43}$/

/**
 * A mailbox password as the mail engine checks it. It is made when the change
 * is requested, so the password itself is never stored or sent on. The salt
 * comes from a keyed hash instead of a random number: the same request sent
 * twice (Idempotency-Key) stays the same request.
 */
export async function hashMailPassword(address: string, password: string) {
  const salt = createHmac('sha256', env.get('APP_KEY').release())
    .update(`rootadmin mail salt\0${address}\0${password}`)
    .digest()
    .subarray(0, 16)
  const key = await run(password.normalize('NFC'), salt, 32, { N: 1 << 14, r: 8, p: 2 })
  return `$scrypt$ln=14,r=8,p=2$${b64(salt)}$${b64(key)}`
}
