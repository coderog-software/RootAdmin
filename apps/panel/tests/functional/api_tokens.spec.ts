import { test } from '@japa/runner'
import env from '#start/env'
import { DateTime } from 'luxon'
import db from '@adonisjs/lucid/services/db'
import User from '#models/user'
import testUtils from '@adonisjs/core/services/test_utils'

const base = () => `http://${env.get('HOST')}:${env.get('PORT')}`
const me = (token?: string) =>
  fetch(`${base()}/api/v1/me`, {
    headers: { Accept: 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
  })

async function issue(user: User, scopes: string[]) {
  const token = await User.accessTokens.create(user, scopes)
  return token.value!.release()
}

test.group('API tokens and AI agents', (group) => {
  group.each.setup(() => testUtils.db().withGlobalTransaction())

  test('rejects requests without a valid token', async ({ assert }) => {
    const none = await me()
    const bogus = await me('ra_not-a-real-token')
    assert.equal(none.status, 401)
    assert.equal(bogus.status, 401)
  })

  test('a token identifies its owner and scopes', async ({ assert }) => {
    const user = await User.create({
      email: 'a@example.com',
      password: 'a-long-passphrase',
      role: 'admin',
    })
    const res = await me(await issue(user, ['projects:read']))
    assert.equal(res.status, 200)
    const body = (await res.json()) as { kind: string; scopes: string[] }
    assert.equal(body.kind, 'human')
    assert.deepEqual(body.scopes, ['projects:read'])
  })

  test('AI agents authenticate with their own tokens', async ({ assert }) => {
    const agent = await User.create({
      email: 'bot@agents.rootadmin.invalid',
      password: 'x'.repeat(40),
      kind: 'agent',
      role: 'viewer',
    })
    const res = await me(await issue(agent, ['servers:read']))
    const body = (await res.json()) as { kind: string; role: string }
    assert.equal(body.kind, 'agent')
    assert.equal(body.role, 'viewer')
  })

  test('tokens of disabled principals stop working', async ({ assert }) => {
    const agent = await User.create({
      email: 'off@agents.rootadmin.invalid',
      password: 'x'.repeat(40),
      kind: 'agent',
      role: 'viewer',
      disabledAt: DateTime.now(),
    })
    const res = await me(await issue(agent, ['servers:read']))
    assert.equal(res.status, 401)
  })

  test('only a hash of the token is stored', async ({ assert }) => {
    const user = await User.create({ email: 'h@example.com', password: 'a-long-passphrase' })
    const secret = await issue(user, ['projects:read'])
    const stored = await db.from('auth_access_tokens').where('tokenable_id', user.id).first()
    assert.notInclude(stored.hash, secret.split('.').pop()!)
    assert.isTrue(secret.startsWith('ra_'))
  })
})
