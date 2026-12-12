import { test } from '@japa/runner'
import { base32Decode, base32Encode, hotp, verifyTotp, generateSecret } from '#services/totp'

// RFC 6238 test secret "12345678901234567890" (ASCII).
const RFC_SECRET = base32Encode(Buffer.from('12345678901234567890'))

test.group('TOTP', () => {
  test('base32 round-trips', ({ assert }) => {
    const buf = Buffer.from('rootadmin-secret')
    assert.deepEqual(base32Decode(base32Encode(buf)), buf)
    assert.equal(RFC_SECRET, 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ')
  })

  test('matches RFC 6238 vectors (last 6 digits)', ({ assert }) => {
    assert.equal(hotp(RFC_SECRET, Math.floor(59 / 30)), '287082')
    assert.equal(hotp(RFC_SECRET, Math.floor(1111111109 / 30)), '081804')
    assert.equal(hotp(RFC_SECRET, Math.floor(1234567890 / 30)), '005924')
  })

  test('accepts one step of drift and returns the step', ({ assert }) => {
    const now = 1234567890 * 1000
    const step = Math.floor(1234567890 / 30)
    assert.equal(verifyTotp(RFC_SECRET, hotp(RFC_SECRET, step), now), step)
    assert.equal(verifyTotp(RFC_SECRET, hotp(RFC_SECRET, step - 1), now), step - 1)
    assert.isNull(verifyTotp(RFC_SECRET, hotp(RFC_SECRET, step - 2), now))
  })

  test('rejects malformed codes', ({ assert }) => {
    assert.isNull(verifyTotp(RFC_SECRET, 'abcdef'))
    assert.isNull(verifyTotp(RFC_SECRET, '12345'))
  })

  test('generates 160-bit secrets', ({ assert }) => {
    assert.lengthOf(base32Decode(generateSecret()), 20)
  })
})
