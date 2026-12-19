import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, statSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { createPlugin, manifestOf, sign, verify } from '../src/index.mjs'

const spec = (dir, extra = {}) => ({
  id: 'hello',
  name: 'Hello',
  version: '1.0.0',
  scopes: ['projects:read'],
  setupCode: 'ABCD-EFGH-IJKL',
  stateFile: join(dir, 'state.json'),
  log: () => {},
  operations: {
    greet: {
      title: 'Say hello',
      risk: 'low',
      fields: [{ name: 'who', label: 'Who', type: 'text' }],
      run: (input, ctx) => ({ message: `Hello ${input.who}`, by: ctx.actor.name }),
    },
    fail: { title: 'Fails', run: () => { throw new Error('nope') } },
  },
  events: { 'deploy.failed': () => {} },
  ...extra,
})

async function start(s) {
  const plugin = createPlugin(s)
  const server = await plugin.listen(0)
  const base = `http://127.0.0.1:${server.address().port}`
  return { plugin, server, base }
}

const pairing = { pluginId: randomUUID(), secret: 'x'.repeat(48), token: 'ra_token', panelUrl: 'https://panel.example' }

function signed(base, path, body, secret = pairing.secret, delivery = randomUUID(), plugin = pairing.pluginId) {
  const text = JSON.stringify(body)
  return fetch(base + path, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-RootAdmin-Plugin': plugin,
      'X-RootAdmin-Delivery': delivery,
      'X-RootAdmin-Signature': sign(secret, path, text),
    },
    body: text,
  })
}

test('signatures cover the time, the path and the body', () => {
  const h = sign('s'.repeat(32), '/events', '{}')
  assert.equal(verify('s'.repeat(32), '/events', '{}', h), null)
  assert.equal(verify('s'.repeat(32), '/operations/greet', '{}', h), 'bad signature')
  assert.equal(verify('s'.repeat(32), '/events', '{"a":1}', h), 'bad signature')
  assert.equal(verify('t'.repeat(32), '/events', '{}', h), 'bad signature')
  const old = sign('s'.repeat(32), '/events', '{}', Math.floor(Date.now() / 1000) - 1000)
  assert.equal(verify('s'.repeat(32), '/events', '{}', old), 'signature too old')
  assert.match(verify('s', '/events', '{}', undefined), /missing/)
})

test('the manifest names operations, fields, scopes and events', () => {
  const m = manifestOf(spec('/tmp'))
  assert.equal(m.protocol, 1)
  assert.deepEqual(m.operations.map((o) => o.name), ['greet', 'fail'])
  assert.equal(m.operations[1].risk, 'medium')
  assert.deepEqual(m.events, ['deploy.failed'])
  assert.throws(() => manifestOf({ ...spec('/tmp'), id: 'Bad-Id' }), /Plugin id/)
})

test('pairs once with the setup code, then runs signed operations only', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'plugin-'))
  const { plugin, server, base } = await start(spec(dir))
  try {
    const manifest = await (await fetch(`${base}/rootadmin-plugin.json`)).json()
    assert.equal(manifest.id, 'hello')

    // Nothing runs before pairing.
    assert.equal((await signed(base, '/operations/greet', { input: { who: 'a' } })).status, 401)

    const wrong = await fetch(`${base}/connect`, { method: 'POST', body: JSON.stringify({ ...pairing, setupCode: 'WRONG-CODE-XXXX' }) })
    assert.equal(wrong.status, 403)
    const ok = await fetch(`${base}/connect`, { method: 'POST', body: JSON.stringify({ ...pairing, setupCode: 'ABCD-EFGH-IJKL' }) })
    assert.equal(ok.status, 200)
    assert.ok(plugin.connected)
    assert.equal(statSync(join(dir, 'state.json')).mode & 0o777, 0o600)
    const again = await fetch(`${base}/connect`, { method: 'POST', body: JSON.stringify({ ...pairing, setupCode: 'ABCD-EFGH-IJKL' }) })
    assert.equal(again.status, 409)

    const run = await signed(base, '/operations/greet', { input: { who: 'Ada' }, actor: { name: 'Owner' } })
    assert.equal(run.status, 200)
    assert.deepEqual((await run.json()).result, { message: 'Hello Ada', by: 'Owner' })

    const failed = await signed(base, '/operations/fail', { input: {}, actor: {} })
    assert.equal(failed.status, 422)
    assert.equal((await failed.json()).error, 'nope')

    // Wrong secret, wrong plugin id, and a replayed delivery are refused.
    assert.equal((await signed(base, '/operations/greet', { input: {} }, 'y'.repeat(48))).status, 401)
    assert.equal((await signed(base, '/operations/greet', { input: {} }, pairing.secret, randomUUID(), randomUUID())).status, 401)
    const id = randomUUID()
    assert.equal((await signed(base, '/events', { event: 'deploy.failed' }, pairing.secret, id)).status, 200)
    assert.equal((await signed(base, '/events', { event: 'deploy.failed' }, pairing.secret, id)).status, 401)
  } finally {
    server.close()
  }

  // The pairing survives a restart.
  const again = await start(spec(dir))
  try {
    assert.ok(again.plugin.connected)
    assert.ok(existsSync(join(dir, 'state.json')))
  } finally {
    again.server.close()
  }
})

test('the API client sends the plugin token to the paired panel', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'plugin-'))
  const { plugin, server, base } = await start(spec(dir))
  try {
    await fetch(`${base}/connect`, { method: 'POST', body: JSON.stringify({ ...pairing, setupCode: 'ABCD-EFGH-IJKL' }) })
    const calls = []
    plugin.api.fetch = async (url, init) => {
      calls.push({ url, init })
      return new Response(JSON.stringify({ id: 'op1', status: 'succeeded' }), { status: 202 })
    }
    const out = await plugin.api.run('project.build', { projectId: 'p' }, 10)
    assert.equal(out.status, 'succeeded')
    assert.equal(calls[0].url, 'https://panel.example/api/v1/operations?wait=10')
    assert.equal(calls[0].init.headers.Authorization, 'Bearer ra_token')
  } finally {
    server.close()
  }
})
