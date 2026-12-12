import { test } from '@japa/runner'
import env from '#start/env'
import User from '#models/user'
import testUtils from '@adonisjs/core/services/test_utils'

const base = () => `http://${env.get('HOST')}:${env.get('PORT')}`
const get = (path: string) => fetch(`${base()}${path}`, { redirect: 'manual' })

test.group('Security baseline', (group) => {
  group.each.setup(() => testUtils.db().withGlobalTransaction())

  test('sends a strict Content-Security-Policy and hardening headers', async ({ assert }) => {
    const res = await get('/setup')
    const csp = res.headers.get('content-security-policy') ?? ''
    assert.include(csp, "default-src 'self'")
    assert.include(csp, "object-src 'none'")
    assert.include(csp, "frame-ancestors 'none'")
    assert.match(csp, /script-src 'self' 'nonce-[\w-]+'/)
    assert.equal(res.headers.get('x-frame-options'), 'DENY')
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff')
  })

  test('session cookie is HttpOnly and SameSite=Strict', async ({ assert }) => {
    const res = await get('/setup')
    const session = res.headers.getSetCookie().find((c) => c.startsWith('ra_session='))
    assert.exists(session)
    assert.include(session!, 'HttpOnly')
    assert.include(session!, 'SameSite=Strict')
  })

  test('app pages require sign-in', async ({ assert }) => {
    const res = await get('/overview')
    assert.equal(res.status, 302)
    assert.equal(res.headers.get('location'), '/login')
  })

  test('login sends people to first-run setup while no owner exists', async ({ assert }) => {
    const res = await get('/login')
    assert.equal(res.headers.get('location'), '/setup')
  })

  test('setup is closed once an owner exists', async ({ assert }) => {
    await User.create({
      fullName: 'Owner',
      email: 'owner@example.com',
      password: 'a-long-passphrase',
    })
    const res = await get('/setup')
    assert.equal(res.status, 302)
    assert.equal(res.headers.get('location'), '/login')
  })
})
