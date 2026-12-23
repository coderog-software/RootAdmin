import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { main } from '../src/cli.mjs'
import { parseInput } from '../src/client.mjs'
import { checkUrl } from '../src/config.mjs'

/** A fake panel: records calls and answers like the real API. */
function fakePanel() {
  const calls = []
  let polls = 0
  const fetch = async (url, init = {}) => {
    const u = new URL(url)
    calls.push({ method: init.method ?? 'GET', path: u.pathname + u.search, headers: init.headers, body: init.body })
    const json = (status, body) => new Response(JSON.stringify(body), { status })
    if (init.headers?.Authorization !== 'Bearer ra_good') return json(401, { errors: [{ message: 'Unauthorized access' }] })
    if (u.pathname === '/api/v1/me') return json(200, { id: 1, name: 'Ann', kind: 'human', role: 'admin', scopes: ['servers:read'] })
    if (u.pathname === '/api/v1/operations' && init.method === 'POST') {
      return json(202, { data: { id: 'op-1', name: 'system.health', status: 'queued', result: null, error: null } })
    }
    if (u.pathname === '/api/v1/operations/op-1') {
      polls++
      return json(200, {
        data: { id: 'op-1', name: 'system.health', status: polls > 1 ? 'succeeded' : 'running', result: polls > 1 ? { ok: true } : null, error: null },
      })
    }
    if (u.pathname === '/api/v1/servers') return json(200, { data: [{ id: 's1', name: 'web-1', status: 'online', hostname: 'h', os: 'Ubuntu' }] })
    return json(404, { error: 'not found' })
  }
  return { fetch, calls }
}

test('login checks the token, saves it privately, and commands use it', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ra-cli-'))
  const env = { XDG_CONFIG_HOME: dir }
  const panel = fakePanel()
  const lines = []
  const io = { env, fetch: panel.fetch, out: (s) => lines.push(s), readToken: async () => 'ra_good\n' }

  assert.equal(await main(['login', '--url', 'http://localhost:3333'], io), 0)
  const info = await stat(join(dir, 'rootadmin', 'config.json'))
  assert.equal(info.mode & 0o777, 0o600)

  assert.equal(await main(['servers'], io), 0)
  assert.match(lines.at(-1), /web-1\s+online/)

  assert.equal(await main(['run', 'system.health', '--idempotency-key', 'cli-key-0001'], { ...io }), 0)
  assert.match(lines.at(-1), /succeeded/)
  const post = panel.calls.find((c) => c.method === 'POST')
  assert.equal(post.headers['Idempotency-Key'], 'cli-key-0001')
  assert.deepEqual(JSON.parse(post.body), { name: 'system.health', input: {} })
})

test('a bad token is refused at login', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ra-cli-'))
  const panel = fakePanel()
  await assert.rejects(
    main(['login', '--url', 'http://localhost:3333'], {
      env: { XDG_CONFIG_HOME: dir },
      fetch: panel.fetch,
      out: () => {},
      readToken: async () => 'ra_bad',
    }),
    /401/
  )
})

test('input parsing and URL safety', () => {
  assert.deepEqual(parseInput(['enabled=true', 'message=a=b', 'service=nginx']), {
    enabled: true,
    message: 'a=b',
    service: 'nginx',
  })
  assert.throws(() => parseInput(['__proto__=x']))
  assert.throws(() => parseInput(['novalue']))
  assert.equal(checkUrl('https://panel.example.com/x'), 'https://panel.example.com')
  assert.throws(() => checkUrl('http://panel.example.com'))
  assert.throws(() => checkUrl('https://u:p@panel.example.com'))
})
