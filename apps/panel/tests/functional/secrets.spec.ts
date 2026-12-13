import { test } from '@japa/runner'
import { DateTime } from 'luxon'
import testUtils from '@adonisjs/core/services/test_utils'
import User from '#models/user'
import Server from '#models/server'
import Project from '#models/project'
import Secret from '#models/secret'
import Operation from '#models/operation'
import engine from '#services/operation_engine'
import { actorFromUser } from '#services/actor'
import { envFor } from '#services/deploys'
import { fillReferences, mask, open, referencesIn, seal } from '#services/vault'
import '#app/operations/index'

let n = 0
const user = (role = 'owner') =>
  User.create({
    email: `vault${++n}@example.com`,
    password: 'a-long-passphrase-xxxxxxxxxxxxxxxxxxxxxxx',
    role,
    kind: 'human',
  })

async function run(name: string, input: Record<string, unknown>, by: User) {
  const { operation } = await engine.request(name, input, actorFromUser(by, 'ui'))
  await engine.drain()
  await operation.refresh()
  return operation
}

async function project(name = 'Shop') {
  const server = new Server()
  server.merge({ name: 'web-1', enrolledAt: DateTime.now(), lastSeenAt: DateTime.now() })
  await server.save()
  const p = new Project()
  p.merge({
    name,
    slug: name.toLowerCase(),
    webhookSecret: 'x'.repeat(40),
    repoUrl: 'https://github.com/acme/shop.git',
    branch: 'main',
    serverId: server.id,
  })
  await p.save()
  return p
}

test.group('Vault sealing', () => {
  test('values open only for the same secret and version', ({ assert }) => {
    const sealed = seal('id-1', 1, 'hunter2-long')
    assert.notInclude(sealed, 'hunter2')
    assert.equal(open('id-1', 1, sealed), 'hunter2-long')
    assert.throws(() => open('id-2', 1, sealed))
    assert.throws(() => open('id-1', 2, sealed))
    const [format, , iv, tag, body] = sealed.split(':')
    assert.throws(() => open('id-1', 1, [format, 'deadbeef', iv, tag, body].join(':')), /another/)
  })

  test('references are found, filled and must exist', ({ assert }) => {
    const value = 'postgres://app:${secret:DB_PASS}@db/${secret:DB_NAME}?x=${secret:DB_PASS}'
    assert.deepEqual(referencesIn(value), ['DB_PASS', 'DB_NAME'])
    const values = new Map([
      ['DB_PASS', 'p4ss'],
      ['DB_NAME', 'shop'],
    ])
    assert.equal(fillReferences(value, values), 'postgres://app:p4ss@db/shop?x=p4ss')
    assert.throws(() => fillReferences('${secret:NOPE}', values), /NOPE/)
    assert.deepEqual(referencesIn('${secret:lower} $DB_PASS'), [])
  })

  test('mask hides values but not short ones', ({ assert }) => {
    const text = 'token=abcdef123456 user=abc key=abcdef123456789'
    assert.equal(
      mask(text, ['abcdef123456', 'abcdef123456789', 'abc']),
      'token=[secret] user=abc key=[secret]'
    )
  })
})

test.group('Secrets vault', (group) => {
  group.each.setup(() => testUtils.db().withGlobalTransaction())

  test('admins store secrets; values never appear in the operation or list', async ({ assert }) => {
    const owner = await user()
    const op = await run(
      'secret.set',
      { name: 'STRIPE_KEY', value: 'sk_live_supersecretvalue', description: 'Stripe' },
      owner
    )
    assert.equal(op.status, 'succeeded', op.error ?? '')
    const stored = await Operation.findOrFail(op.id)
    assert.notInclude(stored.input, 'supersecret')
    assert.notInclude(stored.result ?? '', 'supersecret')

    const s = await Secret.findByOrFail('name', 'STRIPE_KEY')
    assert.notInclude(s.value, 'supersecret')
    assert.equal(s.version, 1)
    assert.equal(s.reveal(), 'sk_live_supersecretvalue')

    // Replacing makes a new version; the old sealed value is no longer valid.
    const oldSealed = s.value
    await run('secret.set', { name: 'STRIPE_KEY', value: 'sk_live_rotatedvalue' }, owner)
    await s.refresh()
    assert.equal(s.version, 2)
    assert.equal(s.reveal(), 'sk_live_rotatedvalue')
    assert.throws(() => open(s.id, 2, oldSealed))
    assert.equal(s.description, 'Stripe')

    const list = await run('secret.list', {}, owner)
    assert.notInclude(list.result ?? '', 'sk_live')
    assert.include(list.result ?? '', 'STRIPE_KEY')
  })

  test('members cannot store or remove secrets', async ({ assert }) => {
    const member = await user('member')
    await assert.rejects(() =>
      engine.request('secret.set', { name: 'X_KEY', value: 'value' }, actorFromUser(member, 'ui'))
    )
    await assert.rejects(() =>
      engine.request('secret.remove', { name: 'X_KEY' }, actorFromUser(member, 'ui'))
    )
    const list = await run('secret.list', {}, member)
    assert.equal(list.status, 'succeeded')
  })

  test('deploys fill references, project secrets win, missing ones fail', async ({ assert }) => {
    const owner = await user()
    const shop = await project()
    await run('secret.set', { name: 'DB_PASS', value: 'shared-password' }, owner)
    await run('secret.set', { name: 'API_KEY', value: 'shared-api-key' }, owner)
    await run(
      'secret.set',
      { name: 'API_KEY', value: 'shop-only-api-key', projectId: shop.id },
      owner
    )

    const set = await run(
      'project.env.set',
      {
        projectId: shop.id,
        environment: 'production',
        key: 'DATABASE_URL',
        value: 'postgres://app:${secret:DB_PASS}@db/shop',
      },
      owner
    )
    assert.equal(set.status, 'succeeded', set.error ?? '')
    await run(
      'project.env.set',
      { projectId: shop.id, environment: 'production', key: 'API', value: '${secret:API_KEY}' },
      owner
    )

    const env = await envFor(shop, 'production', 3000)
    assert.equal(env.DATABASE_URL, 'postgres://app:shared-password@db/shop')
    assert.equal(env.API, 'shop-only-api-key')
    const used = await Secret.findByOrFail('name', 'DB_PASS')
    assert.isNotNull(used.lastUsedAt)

    // Unknown references are refused when set.
    const bad = await run(
      'project.env.set',
      { projectId: shop.id, environment: 'production', key: 'X', value: '${secret:NOPE}' },
      owner
    )
    assert.equal(bad.status, 'failed')
    assert.include(bad.error ?? '', 'NOPE')

    // Another project cannot see the shop's own secret.
    const other = await project('Blog')
    const otherSet = await run(
      'project.env.set',
      { projectId: other.id, environment: 'production', key: 'API', value: '${secret:API_KEY}' },
      owner
    )
    assert.equal(otherSet.status, 'succeeded')
    const otherEnv = await envFor(other, 'production', 0)
    assert.equal(otherEnv.API, 'shared-api-key')

    // Removing a secret in use is refused unless forced; then deploys fail clearly.
    const refused = await run('secret.remove', { name: 'DB_PASS' }, owner)
    assert.equal(refused.status, 'failed')
    assert.include(refused.error ?? '', 'Shop/production/DATABASE_URL')
    const forced = await run('secret.remove', { name: 'DB_PASS', force: true }, owner)
    assert.equal(forced.status, 'succeeded', forced.error ?? '')
    await assert.rejects(() => envFor(shop, 'production', 3000), /DB_PASS/)
  })

  test('usage counts only projects that get the shared value', async ({ assert }) => {
    const owner = await user()
    const shop = await project()
    const blog = await project('Blog')
    await run('secret.set', { name: 'API_KEY', value: 'shared-api-key' }, owner)
    await run('secret.set', { name: 'API_KEY', value: 'shop-api-key', projectId: shop.id }, owner)
    for (const p of [shop, blog]) {
      await run(
        'project.env.set',
        { projectId: p.id, environment: 'preview', key: 'API', value: '${secret:API_KEY}' },
        owner
      )
    }
    const { listSecrets } = await import('#app/operations/secrets')
    const list = await listSecrets(null)
    const shared = list.find((s) => s.name === 'API_KEY' && !s.projectId)!
    const own = list.find((s) => s.name === 'API_KEY' && s.projectId)!
    assert.deepEqual(
      shared.usedBy.map((u) => u.project),
      ['Blog']
    )
    assert.deepEqual(
      own.usedBy.map((u) => u.project),
      ['Shop']
    )
  })

  test('logs are masked with the secrets a project sees', async ({ assert }) => {
    const owner = await user()
    const shop = await project()
    await run('secret.set', { name: 'TOKEN', value: 'tok-123456789' }, owner)
    await run('secret.set', { name: 'MINE', value: 'mine-abcdefgh', projectId: shop.id }, owner)
    const text = 'boot with tok-123456789 and mine-abcdefgh'
    assert.equal(await Secret.maskFor(shop.id, text), 'boot with [secret] and [secret]')
    assert.equal(await Secret.maskFor(null, text), 'boot with [secret] and mine-abcdefgh')
    assert.equal(await Secret.maskFor('all', text), 'boot with [secret] and [secret]')
  })
})
