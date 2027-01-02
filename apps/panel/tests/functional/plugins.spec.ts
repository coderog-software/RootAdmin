import http from 'node:http'
import type net from 'node:net'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from '@japa/runner'
import testUtils from '@adonisjs/core/services/test_utils'
import { createPlugin, type PluginEvent, type PluginSpec } from '@rootadmin/plugin-sdk'
import User from '#models/user'
import Plugin from '#models/plugin'
import engine from '#services/operation_engine'
import { actorFromUser } from '#services/actor'
import { operations } from '#app/operations/registry'
import { emit } from '#services/alerts'
import { parseManifest, syncPlugins } from '#services/plugins'
import '#app/operations/index'

/** M18: plugins as outside services (ADR 0039). */

const CODE = 'ABCD-EFGH-IJKL'

/** One URL whose plugin can be swapped, to test manifest changes. */
function host() {
  let current: http.RequestListener = (_req, res) => res.end()
  const server = http.createServer((req, res) => current(req, res))
  return {
    server,
    use(h: http.RequestListener) {
      current = h
    },
    async start() {
      await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
      return `http://127.0.0.1:${(server.address() as net.AddressInfo).port}`
    },
  }
}

function helloSpec(dir: string, extra: Partial<PluginSpec> = {}): PluginSpec {
  return {
    id: 'hello',
    name: 'Hello',
    version: '1.0.0',
    description: 'Says hello',
    scopes: ['projects:read'],
    setupCode: CODE,
    stateFile: join(dir, 'state.json'),
    log: () => {},
    operations: {
      greet: {
        title: 'Say hello',
        risk: 'low',
        fields: [{ name: 'who', label: 'Who', type: 'text' }],
        run: (input, ctx) => ({ message: `Hello ${input.who}`, by: ctx.actor.name }),
      },
    },
    ...extra,
  }
}

async function admin() {
  return User.create({
    email: 'owner@plugins.example',
    password: 'a-long-passphrase',
    role: 'owner',
  })
}

async function run(name: string, input: Record<string, unknown>, user: User) {
  const { operation } = await engine.request(name, input, actorFromUser(user, 'ui'))
  await engine.drain()
  await operation.refresh()
  return operation
}

test.group('Plugins (M18)', (group) => {
  group.each.setup(() => testUtils.db().withGlobalTransaction())
  group.each.teardown(async () => {
    // The registry outlives the rolled-back transaction: drop plugin operations.
    await Plugin.query().delete()
    await syncPlugins()
  })

  test('install pairs with the plugin; its operations run as ordinary operations', async ({
    assert,
  }) => {
    const h = host()
    const url = await h.start()
    const plugin = createPlugin(helloSpec(mkdtempSync(join(tmpdir(), 'plug-'))))
    h.use(plugin.handler)
    try {
      const owner = await admin()
      const install = await run('plugin.install', { url, setupCode: CODE, privateOk: true }, owner)
      assert.equal(install.status, 'succeeded', install.error ?? '')
      assert.notInclude(install.input, CODE, 'the setup code is stored encrypted')
      assert.isTrue(plugin.connected)
      const row = await Plugin.findByOrFail('slug', 'hello')
      assert.notInclude(row.secret, 'base64', 'secret is encrypted')

      // It acts as its own AI agent, with only the scopes it asked for.
      const agent = await User.findOrFail(row.agentUserId!)
      assert.equal(agent.kind, 'agent')
      assert.equal(agent.role, 'member')
      const tokens = await User.accessTokens.all(agent)
      assert.deepEqual(tokens[0].abilities, ['projects:read'])

      const def = operations.get('plugin.hello.greet')
      assert.exists(def)
      assert.equal(def!.risk, 'low')
      assert.equal(def!.scope, 'tools:call')
      const member = await User.create({
        email: 'm@plugins.example',
        password: 'a-long-passphrase',
        role: 'member',
      })
      const greet = await run('plugin.hello.greet', { who: 'Ada' }, member)
      assert.equal(greet.status, 'succeeded', greet.error ?? '')
      assert.deepEqual(JSON.parse(greet.result!), { message: 'Hello Ada', by: member.email })

      // Input is checked against the manifest before the plugin sees it.
      await assert.rejects(() =>
        engine.request('plugin.hello.greet', {}, actorFromUser(member, 'ui'))
      )
      // Members can't install plugins.
      await assert.rejects(() =>
        engine.request('plugin.install', { url, setupCode: CODE }, actorFromUser(member, 'ui'))
      )
    } finally {
      h.server.close()
    }
  })

  test('a wrong setup code leaves nothing behind', async ({ assert }) => {
    const h = host()
    const url = await h.start()
    h.use(
      createPlugin(helloSpec(mkdtempSync(join(tmpdir(), 'plug-')), { setupCode: 'ZZZZ-ZZZZ-ZZZZ' }))
        .handler
    )
    try {
      const owner = await admin()
      const agentsBefore = await User.query().where('kind', 'agent')
      const op = await run('plugin.install', { url, setupCode: CODE, privateOk: true }, owner)
      assert.equal(op.status, 'failed')
      assert.match(op.error ?? '', /refused the setup code/)
      assert.lengthOf(await Plugin.all(), 0)
      const agentsAfter = await User.query().where('kind', 'agent')
      assert.equal(agentsAfter.length, agentsBefore.length)
      assert.notExists(operations.get('plugin.hello.greet'))
    } finally {
      h.server.close()
    }
  })

  test('private addresses need the admin to allow them', async ({ assert }) => {
    const h = host()
    const url = await h.start()
    h.use(createPlugin(helloSpec(mkdtempSync(join(tmpdir(), 'plug-')))).handler)
    try {
      const op = await run('plugin.install', { url, setupCode: CODE }, await admin())
      assert.equal(op.status, 'failed')
      assert.match(op.error ?? '', /https/)
    } finally {
      h.server.close()
    }
  })

  test('manifests are checked strictly', ({ assert }) => {
    const base = { protocol: 1, id: 'x_plugin', name: 'X', version: '1', operations: [] }
    assert.equal(parseManifest(base).id, 'x_plugin')
    assert.throws(() => parseManifest({ ...base, scopes: ['team:admin'] }), /may not ask/)
    assert.throws(() => parseManifest({ ...base, scopes: ['customers:write'] }), /may not ask/)
    assert.throws(() => parseManifest({ ...base, events: ['server.cpu'] }), /can't get the event/)
    assert.throws(() => parseManifest({ ...base, id: 'Bad-Id' }), /bad id/)
    assert.throws(() => parseManifest({ ...base, protocol: 2 }), /protocol/)
    assert.throws(
      () => parseManifest({ ...base, operations: [{ name: 'a', title: 'A', risk: 'critical' }] }),
      /risk/
    )
    assert.throws(
      () => parseManifest({ ...base, operations: [{ name: 'a', title: 'A', minRole: 'owner' }] }),
      /minRole/
    )
  })

  test('a changed manifest waits for approval; more scopes need a new install', async ({
    assert,
  }) => {
    const dir = mkdtempSync(join(tmpdir(), 'plug-'))
    const h = host()
    const url = await h.start()
    h.use(createPlugin(helloSpec(dir)).handler)
    try {
      const owner = await admin()
      await run('plugin.install', { url, setupCode: CODE, privateOk: true }, owner)
      const row = await Plugin.findByOrFail('slug', 'hello')

      // Version 2 adds an operation (same pairing, same state file).
      const v2 = helloSpec(dir, { version: '2.0.0' })
      v2.operations!.wave = { title: 'Wave', run: () => 'waved' }
      h.use(createPlugin(v2).handler)
      const refresh = await run('plugin.refresh', { pluginId: row.id }, owner)
      assert.deepEqual(JSON.parse(refresh.result!).added, ['wave'])
      assert.notExists(operations.get('plugin.hello.wave'), 'not before approval')
      const approve = await run('plugin.approve', { pluginId: row.id }, owner)
      assert.equal(approve.status, 'succeeded', approve.error ?? '')
      assert.exists(operations.get('plugin.hello.wave'))
      const waved = await run('plugin.hello.wave', {}, owner)
      assert.equal(JSON.parse(waved.result!), 'waved')

      // Version 3 wants to write projects: refused.
      h.use(
        createPlugin(
          helloSpec(dir, { version: '3.0.0', scopes: ['projects:read', 'projects:write'] })
        ).handler
      )
      await run('plugin.refresh', { pluginId: row.id }, owner)
      const more = await run('plugin.approve', { pluginId: row.id }, owner)
      assert.equal(more.status, 'failed')
      assert.match(more.error ?? '', /more scopes/)
    } finally {
      h.server.close()
    }
  })

  test('events reach subscribed plugins; turned off means no operations, events or token', async ({
    assert,
  }) => {
    const got: PluginEvent[] = []
    const h = host()
    const url = await h.start()
    h.use(
      createPlugin(
        helloSpec(mkdtempSync(join(tmpdir(), 'plug-')), {
          events: { 'deploy.failed': (e) => void got.push(e) },
        })
      ).handler
    )
    try {
      const owner = await admin()
      await run('plugin.install', { url, setupCode: CODE, privateOk: true }, owner)
      await emit('deploy.failed', 'project:shop', null, 'Build exited 1')
      for (let i = 0; i < 100 && !got.length; i++) await new Promise((r) => setTimeout(r, 20))
      assert.lengthOf(got, 1)
      assert.equal(got[0].event, 'deploy.failed')
      assert.equal(got[0].message, 'Build exited 1')

      const row = await Plugin.findByOrFail('slug', 'hello')
      await run('plugin.set', { pluginId: row.id, enabled: false }, owner)
      assert.notExists(operations.get('plugin.hello.greet'))
      const agent = await User.findOrFail(row.agentUserId!)
      assert.isNotNull(agent.disabledAt)

      await run('plugin.remove', { pluginId: row.id }, owner)
      assert.lengthOf(await Plugin.all(), 0)
      assert.lengthOf(await User.accessTokens.all(agent), 0)
    } finally {
      h.server.close()
    }
  })
})
