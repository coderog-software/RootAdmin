import { test } from '@japa/runner'
import testUtils from '@adonisjs/core/services/test_utils'
import ace from '@adonisjs/core/services/ace'
import env from '#start/env'
import User from '#models/user'
import Server from '#models/server'
import ServerAdd from '../../commands/server_add.js'

const base = () => `http://${env.get('HOST')}:${env.get('PORT')}`

/** A cookie jar for the first-run setup form. */
async function setupSession(query = '') {
  const jar = new Map<string, string>()
  const keep = (res: Response) => {
    for (const c of res.headers.getSetCookie()) {
      const [pair] = c.split(';')
      const i = pair.indexOf('=')
      jar.set(pair.slice(0, i), pair.slice(i + 1))
    }
  }
  const headers = () => ({
    'Cookie': [...jar].map(([k, v]) => `${k}=${v}`).join('; '),
    'X-XSRF-TOKEN': decodeURIComponent(jar.get('XSRF-TOKEN') ?? ''),
  })
  const page = await fetch(`${base()}/setup${query}`, {
    redirect: 'manual',
    headers: { 'X-Inertia': 'true', 'Accept': 'text/html, application/json' },
  })
  keep(page)
  const props = ((await page.json()) as { props: { locked: boolean; setupToken: string } }).props
  const submit = async (setupToken?: string) => {
    const res = await fetch(`${base()}/setup`, {
      method: 'POST',
      redirect: 'manual',
      headers: { ...headers(), 'Content-Type': 'application/json', 'Accept': 'application/json' },
      body: JSON.stringify({
        fullName: 'First Owner',
        email: 'owner@example.com',
        password: 'a-long-passphrase-for-tests',
        password_confirmation: 'a-long-passphrase-for-tests',
        setupToken,
      }),
    })
    return res.status
  }
  return { props, submit }
}

test.group('Installer support (M19)', (group) => {
  group.each.setup(() => testUtils.db().withGlobalTransaction())

  test('with SETUP_TOKEN, only the setup link creates the owner', async ({ assert, cleanup }) => {
    env.set('SETUP_TOKEN', 'tok-for-tests-123')
    cleanup(() => env.set('SETUP_TOKEN', ''))

    const stranger = await setupSession()
    assert.isTrue(stranger.props.locked)
    assert.equal(await stranger.submit(), 403)
    assert.equal(await stranger.submit('wrong-token'), 403)
    assert.isNull(await User.query().first())

    const holder = await setupSession('?token=tok-for-tests-123')
    assert.isFalse(holder.props.locked)
    assert.equal(holder.props.setupToken, 'tok-for-tests-123')
    assert.equal(await holder.submit(holder.props.setupToken), 302)
    const owner = await User.findByOrFail('email', 'owner@example.com')
    assert.equal(owner.role, 'owner')
  })

  test('without SETUP_TOKEN, setup works as before', async ({ assert }) => {
    const visitor = await setupSession()
    assert.isFalse(visitor.props.locked)
    assert.equal(await visitor.submit(), 302)
    assert.isNotNull(await User.findBy('email', 'owner@example.com'))
  })

  test('server:add prints a working one-time enroll code', async ({ assert }) => {
    const command = await ace.create(ServerAdd, ['--name', 'panel-host'])
    command.ui.switchMode('raw')
    await command.exec()
    command.assertSucceeded()
    const code = command.ui.logger.getLogs().at(-1)?.message ?? ''
    assert.match(code, /^rae_/)
    const server = await Server.findByOrFail('name', 'panel-host')
    assert.isNotNull(server.enrollCodeHash)
    assert.isNull(server.enrolledAt)
    const found = await Server.findByEnrollCode(code)
    assert.equal(found?.id, server.id)
  })
})
