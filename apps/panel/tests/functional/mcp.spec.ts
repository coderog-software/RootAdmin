import { test } from '@japa/runner'
import testUtils from '@adonisjs/core/services/test_utils'
import env from '#start/env'
import User from '#models/user'
import { settings } from '#services/settings'

const base = () => `http://${env.get('HOST')}:${env.get('PORT')}`
const V = '2026-07-28'

let n = 0
async function tokenFor(role: string, scopes: string[], kind = 'agent') {
  const user = await User.create({
    email: `mcp${++n}@example.com`,
    password: 'x'.repeat(40),
    role,
    kind,
    fullName: `MCP ${n}`,
  })
  const token = await User.accessTokens.create(user, scopes)
  return token.value!.release()
}

/** A legacy (initialize-era) client call. */
async function legacy(token: string | null, body: object, headers: Record<string, string> = {}) {
  const res = await fetch(`${base()}/mcp`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Accept': 'application/json, text/event-stream',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...headers,
    },
    body: JSON.stringify({ jsonrpc: '2.0', ...body }),
  })
  const text = await res.text()
  return { status: res.status, body: text ? JSON.parse(text) : null }
}

/** A stateless 2026-07-28 client call, with the required headers. */
function modern(token: string, method: string, params: Record<string, unknown> = {}, extra = {}) {
  return legacy(
    token,
    {
      id: 1,
      method,
      params: {
        ...params,
        _meta: {
          'io.modelcontextprotocol/protocolVersion': V,
          'io.modelcontextprotocol/clientCapabilities': {},
        },
      },
    },
    {
      'MCP-Protocol-Version': V,
      'Mcp-Method': method,
      ...(params.name ? { 'Mcp-Name': String(params.name) } : {}),
      ...extra,
    }
  )
}

test.group('MCP server', (group) => {
  group.each.setup(() => {
    settings.clearCache()
    return testUtils.db().withGlobalTransaction()
  })

  test('needs a token, rejects foreign origins and has no GET stream', async ({ assert }) => {
    const none = await legacy(null, { id: 1, method: 'tools/list' })
    assert.equal(none.status, 401)
    const token = await tokenFor('viewer', ['servers:read'])
    const evil = await legacy(
      token,
      { id: 1, method: 'tools/list' },
      { Origin: 'https://evil.example' }
    )
    assert.equal(evil.status, 403)
    const get = await fetch(`${base()}/mcp`, { headers: { Authorization: `Bearer ${token}` } })
    assert.equal(get.status, 405)
  })

  test('legacy clients: initialize, tools filtered by scope, and a tool call', async ({
    assert,
  }) => {
    const token = await tokenFor('viewer', ['servers:read'])
    const init = await legacy(token, {
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2025-06-18',
        capabilities: {},
        clientInfo: { name: 't', version: '1' },
      },
    })
    assert.equal(init.body.result.protocolVersion, '2025-06-18')
    assert.equal(init.body.result.serverInfo.name, 'rootadmin')

    const note = await legacy(token, { method: 'notifications/initialized' })
    assert.equal(note.status, 202)

    const list = await legacy(token, { id: 2, method: 'tools/list' })
    const names = list.body.result.tools.map((t: { name: string }) => t.name)
    assert.includeMembers(names, ['system_health', 'list_servers', 'server_ping', 'get_operation'])
    assert.notInclude(names, 'system_maintenance_set')
    assert.notInclude(names, 'list_operations')

    const call = await legacy(token, {
      id: 3,
      method: 'tools/call',
      params: { name: 'system_health', arguments: {} },
    })
    assert.isUndefined(call.body.result.isError)
    assert.equal(call.body.result.structuredContent.status, 'succeeded')
    assert.include(call.body.result.content[0].text, 'uptimeSeconds')
  })

  test('AI agents get an approval message for high-risk tools', async ({ assert }) => {
    const token = await tokenFor('admin', ['servers:write'])
    const call = await legacy(token, {
      id: 1,
      method: 'tools/call',
      params: { name: 'system_maintenance_set', arguments: { enabled: true } },
    })
    assert.equal(call.body.result.structuredContent.status, 'awaiting_approval')
    assert.include(call.body.result.content[0].text, 'must approve')

    const bad = await legacy(token, {
      id: 2,
      method: 'tools/call',
      params: { name: 'system_maintenance_set', arguments: { enabled: 'maybe' } },
    })
    assert.isTrue(bad.body.result.isError)
    const unknown = await legacy(token, {
      id: 3,
      method: 'tools/call',
      params: { name: 'nope', arguments: {} },
    })
    assert.equal(unknown.body.error.code, -32602)
  })

  test('2026-07-28 clients: discover, cacheable lists and header validation', async ({
    assert,
  }) => {
    const token = await tokenFor('viewer', ['servers:read'])
    const discover = await modern(token, 'server/discover')
    assert.equal(discover.status, 200)
    assert.include(discover.body.result.supportedVersions, V)
    assert.equal(discover.body.result.resultType, 'complete')
    assert.equal(discover.body.result._meta['io.modelcontextprotocol/serverInfo'].name, 'rootadmin')

    const list = await modern(token, 'tools/list')
    assert.equal(list.body.result.cacheScope, 'private')
    assert.isAbove(list.body.result.ttlMs, 0)

    const mismatch = await modern(
      token,
      'tools/call',
      { name: 'system_health', arguments: {} },
      {
        'Mcp-Name': 'something_else',
      }
    )
    assert.equal(mismatch.status, 400)
    assert.equal(mismatch.body.error.code, -32020)

    const old = await legacy(
      token,
      {
        id: 1,
        method: 'tools/list',
        params: { _meta: { 'io.modelcontextprotocol/protocolVersion': '1900-01-01' } },
      },
      { 'MCP-Protocol-Version': '1900-01-01', 'Mcp-Method': 'tools/list' }
    )
    assert.equal(old.status, 400)
    assert.equal(old.body.error.code, -32022)

    const missing = await modern(token, 'resources/list')
    assert.equal(missing.status, 404)
    assert.equal(missing.body.error.code, -32601)
  })
})

test.group('Servers API', (group) => {
  group.each.setup(() => testUtils.db().withGlobalTransaction())

  test('needs servers:read', async ({ assert }) => {
    const ok = await tokenFor('viewer', ['servers:read'])
    const no = await tokenFor('viewer', ['projects:read'])
    const get = (t: string) =>
      fetch(`${base()}/api/v1/servers`, {
        headers: { Authorization: `Bearer ${t}`, Accept: 'application/json' },
      })
    const allowed = await get(ok)
    const refused = await get(no)
    assert.equal(allowed.status, 200)
    assert.equal(refused.status, 403)
  })
})
