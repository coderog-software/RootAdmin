import { test } from '@japa/runner'
import { setupValidator } from '#validators/user'

const valid = {
  fullName: 'Owner',
  email: 'Owner@Example.com',
  password: 'correct horse battery',
  password_confirmation: 'correct horse battery',
}

test.group('Setup validator', () => {
  test('accepts a long passphrase and normalises the email', async ({ assert }) => {
    const out = await setupValidator.validate(valid)
    assert.equal(out.email, 'owner@example.com')
  })

  test('rejects passwords shorter than 12 characters', async ({ assert }) => {
    await assert.rejects(() =>
      setupValidator.validate({ ...valid, password: 'short', password_confirmation: 'short' })
    )
  })

  test('rejects a mismatched confirmation', async ({ assert }) => {
    await assert.rejects(() =>
      setupValidator.validate({ ...valid, password_confirmation: 'different one' })
    )
  })
})
