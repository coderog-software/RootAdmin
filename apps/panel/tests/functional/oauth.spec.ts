import { createHash, randomBytes } from 'node:crypto'
import { test } from '@japa/runner'
import testUtils from '@adonisjs/core/services/test_utils'
import limiter from '@adonisjs/limiter/services/main'
import { DateTime } from 'luxon'
import env from '#start/env'
import AuditEvent from '#models/audit_event'
import OauthConnection from '#models/oauth_connection'
import OauthToken from '#models/oauth_token'
import Operation from '#models/operation'
import User from '#models/user'
import { AuditLog } from '#services/audit_log'
import { resourceUrl, useClientFetcher } from '#services/oauth'
import { settings } from '#services/settings'
import { PASSWORD, pageFrom, signIn } from '#tests/helpers/session'

const base = () => `http://${env.get('HOST')}:${env.get('PORT')}`
const ISS = 'http://localhost:3333'
const APP = 'https://app.example.com/client.json'
const CLI = 'https://app.example.com/cli.json'
const BACK = 'https://app.example.com/callback'
const documents: Record<string, unknown> = {
  [APP]: {
    client_id: APP,
    client_name: 'Test App',
    redirect_uris: [BACK, 'javascript:alert(1)'],
    token_endpoint_auth_method: 'none',
  },
  [CLI]: {
    client_id: CLI,
    client_name: 'Test\u202e CLI',
    redirect_uris: ['http://localhost/callback', 'http://127.0.0.1/callback'],
    token_endpoint_auth_method: 'none',
  },
  'https://app.example.com/other.json': { client_id: APP, client_name: 'x', redirect_uris: [BACK] },
  'https://app.example.com/secret.json': {
    client_id: 'https://app.example.com/secret.json',
    client_name: 'x',
    redirect_uris: [BACK],
    token_endpoint_auth_method: 'client_secret_post',
  },
}

let n = 0
const person = (role: string, extra = {}) =>
  User.create({
    email: `oauth${++n}@example.com`,
    password: PASSWORD,
    role,
    fullName: `Person ${n}`,
    ...extra,
  })

function pkce() {
  const verifier = randomBytes(32).toString('base64url')
  return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url') }
}

const query = (challenge: string, over: Record<string, string | undefined> = {}) => {
  const all: Record<string, string | undefined> = {
    response_type: 'code',
    client_id: APP,
    redirect_uri: BACK,
    code_challenge: challenge,
    code_challenge_method: 'S256',
    state: 'st&"<1',
    resource: resourceUrl(),
    ...over,
  }
  return new URLSearchParams(
    Object.entries(all).filter((e): e is [string, string] => e[1] !== undefined)
  ).toString()
}

const postToken = async (form: Record<string, string>) => {
  const res = await fetch(`${base()}/oauth/token`, {
    method: 'POST',
    body: new URLSearchParams(form),
  })
  return { status: res.status, headers: res.headers, body: (await res.json()) as any }
}

type Api = Awaited<ReturnType<typeof signIn>>
/** What a page in the browser shows. */
async function view(api: Api, path: string) {
  const { body } = await api('GET', path, undefined, { Accept: 'text/html' })
  return pageFrom(body)
}

/** Allow in the browser and return where the app is sent. */
async function consent(api: Api, qs: string, level?: string, decision = 'allow') {
  const page = await view(api, `/oauth/consent?${qs}`)
  const res = await api(
    'POST',
    '/oauth/consent',
    { id: page.props.id, decision, level },
    { 'X-Inertia': 'true' }
  )
  return { page, res }
}
const HTML = { Accept: 'text/html' }

/** The address in the answer to an Inertia visit. */
async function leave(user: User, qs: string, level?: string, decision = 'allow') {
  const real = globalThis.fetch
  let location: string | null = null
  const api = await signIn(user)
  globalThis.fetch = async (...args) => {
    const res = await real(...args)
    location = res.headers.get('x-inertia-location') ?? location
    return res
  }
  try {
    const { page, res } = await consent(api, qs, level, decision)
    return { page, res, url: location ? new URL(location) : null, api }
  } finally {
    globalThis.fetch = real
  }
}

async function connect(user: User, level = 'operate', clientId = APP, redirect = BACK) {
  const { verifier, challenge } = pkce()
  const { url, api } = await leave(
    user,
    query(challenge, { client_id: clientId, redirect_uri: redirect }),
    level
  )
  const form = {
    grant_type: 'authorization_code',
    code: url!.searchParams.get('code')!,
    redirect_uri: redirect,
    client_id: clientId,
    code_verifier: verifier,
  }
  const answer = await postToken(form)
  return { api, form, answer, access: answer.body.access_token, refresh: answer.body.refresh_token }
}

async function mcp(token: string | null, method: string, params = {}) {
  const res = await fetch(`${base()}/mcp`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  })
  return { status: res.status, headers: res.headers, body: (await res.json()) as any }
}
const call = (token: string, name: string, args = {}) =>
  mcp(token, 'tools/call', { name, arguments: args })
const toolNames = async (token: string) => {
  const { body } = await mcp(token, 'tools/list')
  return body.result.tools.map((t: { name: string }) => t.name)
}
const ping = async (token: string) => {
  const { status } = await mcp(token, 'ping')
  return status
}
const tokenError = async (form: Record<string, string>) => {
  const { body } = await postToken(form)
  return body.error
}
const statusOf = async (id: string) => {
  const { status } = await Operation.findOrFail(id)
  return status
}

test.group('Browser sign-in for MCP', (group) => {
  group.each.setup(async () => {
    settings.clearCache()
    await limiter.clear()
    useClientFetcher(async (url) => ({
      status: documents[url] ? 200 : 404,
      body: JSON.stringify(documents[url] ?? null),
      truncated: false,
    }))
    const rollback = await testUtils.db().withGlobalTransaction()
    return async () => {
      useClientFetcher(null)
      await rollback()
    }
  })

  test('a client with only the URL finds where to sign in', async ({ assert }) => {
    const none = await mcp(null, 'tools/list')
    assert.equal(none.status, 401)
    const where = /resource_metadata="([^"]+)"/.exec(none.headers.get('www-authenticate')!)![1]
    assert.equal(where, `${ISS}/.well-known/oauth-protected-resource/mcp`)
    const get = async (path: string) => {
      const res = await fetch(base() + path)
      return (await res.json()) as any
    }
    const resource = await get(new URL(where).pathname)
    assert.equal(resource.resource, `${ISS}/mcp`)
    assert.deepEqual(resource.authorization_servers, [ISS])
    const server = await get('/.well-known/oauth-authorization-server')
    assert.equal(server.issuer, ISS)
    assert.deepEqual(server.code_challenge_methods_supported, ['S256'])
    assert.isTrue(server.client_id_metadata_document_supported)
    assert.include(server.token_endpoint_auth_methods_supported, 'none')
  })

  test('the landing page never touches the session and escapes the query', async ({ assert }) => {
    const res = await fetch(`${base()}/oauth/authorize?state=%22%3E%3Cscript%3E&client_id=a`)
    const html = await res.text()
    assert.equal(res.status, 200)
    assert.lengthOf(res.headers.getSetCookie(), 0)
    assert.notInclude(html, '<script')
    assert.include(html, 'url=/oauth/consent?state=%22%3E%3Cscript%3E&amp;client_id=a')
    assert.include(res.headers.get('content-security-policy')!, "frame-ancestors 'none'")
  })

  test('allow, collect tokens, call a tool, renew, disconnect', async ({ assert }) => {
    const user = await person('member')
    const { verifier, challenge } = pkce()
    const { page, url, api } = await leave(user, query(challenge), 'operate')
    assert.equal(page.component, 'oauth/consent')
    assert.equal(page.props.app, 'Test App')
    assert.equal(page.props.publisher, 'app.example.com')
    assert.equal(page.props.returnsTo, 'app.example.com')
    assert.equal(url!.origin + url!.pathname, BACK)
    assert.equal(url!.searchParams.get('state'), 'st&"<1')
    assert.equal(url!.searchParams.get('iss'), ISS)

    const form = {
      grant_type: 'authorization_code',
      code: url!.searchParams.get('code')!,
      redirect_uri: BACK,
      client_id: APP,
      code_verifier: verifier,
      resource: resourceUrl(),
    }
    const wrong = await postToken({ ...form, code_verifier: 'x'.repeat(43) })
    assert.equal(wrong.body.error, 'invalid_grant')
    const first = await postToken(form)
    assert.equal(first.status, 200)
    assert.equal(first.headers.get('cache-control'), 'no-store')
    assert.equal(first.body.expires_in, 3600)

    // Only hashes are stored, and the token is good for MCP alone.
    const rows = await OauthToken.all()
    assert.notInclude(JSON.stringify(rows), first.body.access_token)
    const rest = await fetch(`${base()}/api/v1/me`, {
      headers: { Accept: 'application/json', Authorization: `Bearer ${first.body.access_token}` },
    })
    assert.equal(rest.status, 401)

    const health = await call(first.body.access_token, 'system_health')
    assert.equal(health.body.result.structuredContent.status, 'succeeded')
    assert.equal(health.body.result.structuredContent.actor.name, `${user.fullName} via Test App`)

    const renewed = await postToken({
      grant_type: 'refresh_token',
      refresh_token: first.body.refresh_token,
      client_id: APP,
    })
    assert.equal(renewed.status, 200)
    assert.notEqual(renewed.body.refresh_token, first.body.refresh_token)

    const list = await view(api, '/settings/connections')
    assert.lengthOf(list.props.connections, 1)
    assert.equal(list.props.connections[0].level, 'operate')
    await api('DELETE', `/settings/connections/${list.props.connections[0].id}`)
    assert.equal(await ping(renewed.body.access_token), 401)
    const after = await postToken({
      grant_type: 'refresh_token',
      refresh_token: renewed.body.refresh_token,
      client_id: APP,
    })
    assert.equal(after.body.error, 'invalid_grant')

    await AuditLog.verify()
    const events = await AuditEvent.all()
    const actions = events.map((e) => e.action)
    assert.includeMembers(actions, [
      'mcp.connection.allowed',
      'mcp.connection.started',
      'mcp.connection.ended',
    ])
  })

  test('levels cap what a connection may do, and follow role changes', async ({ assert }) => {
    const admin = await person('admin')
    const read = await connect(admin, 'read')
    const operate = await connect(admin, 'operate')
    const full = await connect(admin, 'full')
    const [r, o, f] = [
      await toolNames(read.access),
      await toolNames(operate.access),
      await toolNames(full.access),
    ]
    assert.include(r, 'list_servers')
    assert.notInclude(r, 'project_deploy')
    assert.include(o, 'project_deploy')
    assert.notInclude(o, 'secret_set')
    assert.notInclude(o, 'agent_policy_set')
    assert.include(f, 'secret_set')
    assert.include(f, 'agent_policy_set')
    const denied = await call(read.access, 'project_deploy', {})
    assert.isTrue(denied.body.result.isError)

    admin.role = 'viewer'
    await admin.save()
    assert.notInclude(await toolNames(full.access), 'project_deploy')
    admin.disabledAt = DateTime.now()
    await admin.save()
    assert.equal(await ping(full.access), 401)
    const renew = await postToken({
      grant_type: 'refresh_token',
      refresh_token: full.refresh,
      client_id: APP,
    })
    assert.equal(renew.body.error, 'invalid_grant')
  })

  test('a viewer is only offered, and only given, read access', async ({ assert }) => {
    const viewer = await person('viewer')
    const { page, url } = await leave(viewer, query(pkce().challenge), 'full')
    assert.deepEqual(page.props.levels, ['read'])
    assert.equal(url!.searchParams.get('error'), 'access_denied')
    assert.lengthOf(await OauthConnection.all(), 0)
  })

  test('high-risk requests wait for the person, who confirms them in the web UI', async ({
    assert,
  }) => {
    const user = await person('admin')
    await person('admin') // with two admins, own requests normally need the other one
    const { access, api } = await connect(user, 'full')
    const asked = await call(access, 'system_maintenance_set', { enabled: true })
    assert.equal(asked.body.result.structuredContent.status, 'awaiting_approval')
    assert.include(asked.body.result.content[0].text, 'You must approve')
    const id = asked.body.result.structuredContent.id
    const ok = await api('POST', `/operations/${id}/approve`, {})
    assert.equal(ok.status, 302)
    assert.equal(await statusOf(id), 'queued')
  })

  test('commands from an app wait too, and only that person or an admin decides', async ({
    assert,
  }) => {
    const member = await person('member')
    const { access, api } = await connect(member)
    const args = {
      projectId: '6f0f4b0e-6a53-4c8e-9d0b-0d6f5f5f0a11',
      name: 'nightly',
      schedule: '@daily',
      command: 'printenv',
    }
    const asked = await call(access, 'project_cron_set', args)
    assert.equal(asked.body.result.structuredContent.status, 'awaiting_approval')
    const id = asked.body.result.structuredContent.id
    const other = await signIn(await person('member'))
    await other('POST', `/operations/${id}/approve`, {})
    assert.equal(await statusOf(id), 'awaiting_approval')
    await api('POST', `/operations/${id}/reject`, {})
    assert.equal(await statusOf(id), 'rejected')
  })

  test('a code works once; using it again ends the connection', async ({ assert }) => {
    const { form, access } = await connect(await person('member'))
    assert.equal(await ping(access), 200)
    assert.equal(await tokenError(form), 'invalid_grant')
    assert.equal(await ping(access), 401)
  })

  test('an old refresh token ends the connection, but not a quick retry', async ({ assert }) => {
    const { refresh } = await connect(await person('member'))
    const form = { grant_type: 'refresh_token', refresh_token: refresh, client_id: APP }
    const next = await postToken(form)
    assert.equal(await tokenError(form), 'invalid_grant')
    assert.equal(await ping(next.body.access_token), 200)
    await OauthToken.query()
      .whereNotNull('used_at')
      .where('kind', 'refresh')
      .update({ used_at: DateTime.now().minus({ minutes: 5 }).toSQL({ includeOffset: false }) })
    assert.equal(await tokenError(form), 'invalid_grant')
    assert.equal(await ping(next.body.access_token), 401)
  })

  test('expired codes and tokens are refused', async ({ assert }) => {
    const { access, refresh } = await connect(await person('member'))
    await OauthToken.query().update({
      expires_at: DateTime.now().minus({ minutes: 1 }).toSQL({ includeOffset: false }),
    })
    assert.equal(await ping(access), 401)
    const form = { grant_type: 'refresh_token', refresh_token: refresh, client_id: APP }
    assert.equal(await tokenError(form), 'invalid_grant')
  })

  test('untrusted apps and addresses stop on our own page', async ({ assert }) => {
    const api = await signIn(await person('member'))
    const bad: Record<string, string>[] = [
      { redirect_uri: 'https://evil.example/callback' },
      { redirect_uri: `${BACK}/../x` },
      { redirect_uri: 'javascript:alert(1)' },
      { client_id: 'https://app.example.com/other.json' },
      { client_id: 'https://app.example.com/secret.json' },
      { client_id: 'https://app.example.com/missing.json' },
      { client_id: 'http://app.example.com/client.json' },
      { client_id: 'https://app.example.com/x/../client.json' },
      { client_id: 'my-app' },
      { client_id: CLI, redirect_uri: 'http://localhost:4000/other' },
      { client_id: CLI, redirect_uri: 'http://localhost.evil.example/callback' },
    ]
    for (const over of bad) {
      const res = await api(
        'GET',
        `/oauth/consent?${query(pkce().challenge, over)}`,
        undefined,
        HTML
      )
      assert.equal(res.status, 200, JSON.stringify(over))
      assert.equal(pageFrom(res.body).component, 'oauth/invalid', JSON.stringify(over))
    }
  })

  test('other mistakes go back to the app as errors', async ({ assert }) => {
    const user = await person('member')
    const cases: [Record<string, string | undefined>, string][] = [
      [{ code_challenge_method: 'plain' }, 'invalid_request'],
      [{ code_challenge: undefined }, 'invalid_request'],
      [{ response_type: 'token' }, 'unsupported_response_type'],
      [{ resource: 'https://other.example/mcp' }, 'invalid_target'],
    ]
    const login = await signIn(user)
    for (const [over, code] of cases) {
      const real = globalThis.fetch
      let location = ''
      globalThis.fetch = async (...args) => {
        const res = await real(...args)
        location = res.headers.get('location') ?? ''
        return res
      }
      try {
        await login('GET', `/oauth/consent?${query(pkce().challenge, over)}`, undefined, HTML)
      } finally {
        globalThis.fetch = real
      }
      const url = new URL(location)
      assert.equal(url.origin, 'https://app.example.com')
      assert.equal(url.searchParams.get('error'), code)
      assert.equal(url.searchParams.get('iss'), ISS)
    }
  })

  test('command line apps return to any local port, with a warning', async ({ assert }) => {
    const user = await person('member')
    const back = 'http://localhost:53124/callback'
    const { page } = await leave(
      user,
      query(pkce().challenge, { client_id: CLI, redirect_uri: back }),
      'read'
    )
    assert.isTrue(page.props.local)
    assert.equal(page.props.app, 'Test CLI')
    const { answer } = await connect(user, 'read', CLI, back)
    assert.equal(answer.status, 200)
    // The other app cannot use this one's tokens.
    const stolen = await postToken({
      grant_type: 'refresh_token',
      refresh_token: answer.body.refresh_token,
      client_id: APP,
    })
    assert.equal(stolen.body.error, 'invalid_grant')
  })

  test('cancel says so to the app, and a consent works once', async ({ assert }) => {
    const user = await person('member')
    const { url, page, api } = await leave(user, query(pkce().challenge), undefined, 'cancel')
    assert.equal(url!.searchParams.get('error'), 'access_denied')
    const again = await api('POST', '/oauth/consent', {
      id: page.props.id,
      decision: 'allow',
      level: 'read',
    })
    assert.equal(again.status, 200)
    assert.equal(pageFrom(again.body).component, 'oauth/invalid')
    assert.lengthOf(await OauthConnection.all(), 0)
  })

  test('signed-out people sign in first and come back to the question', async ({ assert }) => {
    const user = await person('member')
    const path = `/oauth/consent?${query(pkce().challenge)}`
    const jar = new Map<string, string>()
    const go = async (url: string, init: RequestInit = {}) => {
      const res = await fetch(base() + url, {
        redirect: 'manual',
        ...init,
        headers: {
          ...HTML,
          'Cookie': [...jar].map(([k, v]) => `${k}=${v}`).join('; '),
          'X-XSRF-TOKEN': decodeURIComponent(jar.get('XSRF-TOKEN') ?? ''),
          ...(init.body ? { 'Content-Type': 'application/json' } : {}),
        },
      })
      for (const c of res.headers.getSetCookie()) {
        const pair = c.split(';')[0]
        jar.set(pair.slice(0, pair.indexOf('=')), pair.slice(pair.indexOf('=') + 1))
      }
      return res
    }
    const out = await go(path)
    assert.match(out.headers.get('location')!, /^\/login(\?|$)/)
    await go('/login')
    const signedIn = await go('/login', {
      method: 'POST',
      body: JSON.stringify({ email: user.email, password: PASSWORD }),
    })
    const back = signedIn.headers.get('location')!
    assert.isTrue(back.startsWith('/oauth/consent?'))
    const shown = await go(back)
    const page = pageFrom(await shown.text())
    assert.equal(page.component, 'oauth/consent')
    assert.equal(page.props.account, user.email)
  })

  test("people end their own connections, admins anyone's", async ({ assert }) => {
    const owner = await person('member')
    const { access } = await connect(owner)
    const c = await OauthConnection.firstOrFail()
    const other = await signIn(await person('member'))
    const refused = await other('DELETE', `/settings/connections/${c.id}`)
    assert.equal(refused.status, 404)
    assert.equal(await ping(access), 200)
    const admin = await signIn(await person('admin'))
    await admin('DELETE', `/settings/connections/${c.id}`)
    assert.equal(await ping(access), 401)
  })
})
