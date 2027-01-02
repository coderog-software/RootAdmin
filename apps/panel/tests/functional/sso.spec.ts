import { createHash, generateKeyPairSync, sign as signData } from 'node:crypto'
import { test } from '@japa/runner'
import testUtils from '@adonisjs/core/services/test_utils'
import env from '#start/env'
import limiter from '@adonisjs/limiter/services/main'
import { DateTime } from 'luxon'
import User from '#models/user'
import engine from '#services/operation_engine'
import { actorFromUser } from '#services/actor'
import { settings } from '#services/settings'
import {
  type OidcTransport,
  DEFAULT_SSO,
  discover,
  useOidcTransport,
  verifyIdToken,
} from '#services/oidc'
import { PASSWORD } from '#tests/helpers/session'
import '#app/operations/index'

const ISSUER = 'https://idp.example.com'
const CLIENT = 'rootadmin-panel'
const base = () => `http://${env.get('HOST')}:${env.get('PORT')}`

const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
const other = generateKeyPairSync('rsa', { modulusLength: 2048 })
const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'k1', use: 'sig', alg: 'RS256' }

const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url')
function idToken(
  claims: Record<string, unknown>,
  opts: { alg?: string; kid?: string; key?: typeof privateKey } = {}
) {
  const head = b64({ alg: opts.alg ?? 'RS256', kid: opts.kid ?? 'k1', typ: 'JWT' })
  const body = b64(claims)
  const sig = signData('sha256', Buffer.from(`${head}.${body}`), opts.key ?? privateKey)
  return `${head}.${body}.${sig.toString('base64url')}`
}
const now = () => Math.floor(Date.now() / 1000)

/** A provider in memory: discovery, keys, and a token endpoint that checks PKCE. */
function fakeProvider() {
  const state = {
    claims: {} as Record<string, unknown>,
    challenge: '',
    nonce: '',
    tokenRequests: [] as { form: Record<string, string>; headers: Record<string, string> }[],
  }
  const t: OidcTransport = {
    async get(url) {
      if (url === `${ISSUER}/.well-known/openid-configuration`) {
        return {
          issuer: ISSUER,
          authorization_endpoint: `${ISSUER}/authorize`,
          token_endpoint: `${ISSUER}/token`,
          jwks_uri: `${ISSUER}/jwks`,
          code_challenge_methods_supported: ['S256'],
        }
      }
      if (url === `${ISSUER}/jwks`) return { keys: [jwk] }
      throw new Error(`unexpected ${url}`)
    },
    async postForm(...[, form, headers]) {
      state.tokenRequests.push({ form, headers })
      const pkce = createHash('sha256').update(form.code_verifier).digest('base64url')
      if (form.code !== 'good-code' || pkce !== state.challenge) throw new Error('invalid_grant')
      return {
        id_token: idToken({
          iss: ISSUER,
          aud: CLIENT,
          exp: now() + 300,
          iat: now(),
          nonce: state.nonce,
          ...state.claims,
        }),
      }
    },
  }
  useOidcTransport(t)
  return state
}

/**
 * A browser: keeps cookies, never follows redirects. With fromAnotherSite it
 * leaves SameSite=Strict cookies out, as browsers do when another site sends
 * someone here.
 */
function browser() {
  const jar = new Map<string, string>()
  const strict = new Set<string>()
  return async (path: string, init: RequestInit = {}, fromAnotherSite = false) => {
    const res = await fetch(path.startsWith('http') ? path : `${base()}${path}`, {
      ...init,
      redirect: 'manual',
      headers: {
        ...(init.headers as Record<string, string>),
        Cookie: [...jar]
          .filter(([k]) => !fromAnotherSite || !strict.has(k))
          .map(([k, v]) => `${k}=${v}`)
          .join('; '),
        ...(jar.has('XSRF-TOKEN')
          ? { 'X-XSRF-TOKEN': decodeURIComponent(jar.get('XSRF-TOKEN')!) }
          : {}),
      },
    })
    for (const c of res.headers.getSetCookie()) {
      const [pair] = c.split(';')
      const i = pair.indexOf('=')
      jar.set(pair.slice(0, i), pair.slice(i + 1))
      if (/;\s*samesite=strict/i.test(c)) strict.add(pair.slice(0, i))
      else strict.delete(pair.slice(0, i))
    }
    return res
  }
}

let n = 0
const user = (role = 'owner', email = `sso${++n}@example.com`) =>
  User.create({ email, password: PASSWORD, role, kind: 'human' })

async function configure(by: User, extra: Record<string, unknown> = {}) {
  const { operation } = await engine.request(
    'sso.oidc.set',
    { enabled: true, issuer: ISSUER, clientId: CLIENT, clientSecret: 's3cret', ...extra },
    actorFromUser(by, 'ui')
  )
  await engine.drain()
  await operation.refresh()
  return operation
}

/** Back from the provider: the landing page, then the step it moves on to. */
async function comeBack(go: ReturnType<typeof browser>, query: string) {
  const landing = await go(`/login/sso/callback?${query}`, {}, true)
  const html = await landing.text()
  const next = html.match(/http-equiv="refresh" content="0;url=([^"]*)"/)?.[1]
  if (!next) throw new Error(`no landing page (HTTP ${landing.status})`)
  return { landing, next, back: await go(next.replaceAll('&amp;', '&')) }
}

/** Runs the whole sign-in: start, provider, callback. Returns where it ended. */
async function signInWith(
  provider: ReturnType<typeof fakeProvider>,
  claims: Record<string, unknown>,
  code = 'good-code'
) {
  const go = browser()
  await go('/login')
  const start = await go('/login/sso')
  const to = new URL(start.headers.get('location')!)
  provider.challenge = to.searchParams.get('code_challenge')!
  provider.nonce = to.searchParams.get('nonce')!
  provider.claims = claims
  const { back } = await comeBack(go, `code=${code}&state=${to.searchParams.get('state')}`)
  return { go, to, location: back.headers.get('location') ?? '', status: back.status }
}

test.group('OIDC ID tokens', (group) => {
  group.each.teardown(() => useOidcTransport(null))

  test('only properly signed tokens for this app and sign-in pass', async ({ assert }) => {
    fakeProvider()
    const c = { ...DEFAULT_SSO, issuer: ISSUER, clientId: CLIENT }
    const d = await discover(ISSUER)
    const good = { iss: ISSUER, aud: CLIENT, sub: 'u1', exp: now() + 60, iat: now(), nonce: 'n' }
    const claims = await verifyIdToken(c, d, idToken(good), 'n')
    assert.equal(claims.sub, 'u1')

    const bad: [string, string, RegExp][] = [
      [idToken({ ...good, aud: 'someone-else' }), 'n', /another app/],
      [idToken({ ...good, aud: [CLIENT, 'x'] }), 'n', /another app/],
      [idToken({ ...good, iss: 'https://evil.example.com' }), 'n', /another issuer/],
      [idToken({ ...good, exp: now() - 600 }), 'n', /expired/],
      [idToken(good), 'other-nonce', /does not match/],
      [idToken(good, { key: other.privateKey }), 'n', /signature/],
      [idToken(good, { kid: 'unknown' }), 'n', /does not list/],
      [`${b64({ alg: 'none' })}.${b64(good)}.`, 'n', /not allowed/],
      [`${b64({ alg: 'HS256', kid: 'k1' })}.${b64(good)}.xx`, 'n', /not allowed/],
      ['not-a-token', 'n', /malformed/],
    ]
    for (const [token, nonce, why] of bad) {
      await assert.rejects(() => verifyIdToken(c, d, token, nonce), why)
    }
    assert.isOk(
      await verifyIdToken(c, d, idToken({ ...good, aud: [CLIENT, 'x'], azp: CLIENT }), 'n')
    )
  })

  test('discovery must name the same issuer and use https', async ({ assert }) => {
    useOidcTransport({
      async get() {
        return { issuer: 'https://other.example.com', authorization_endpoint: 'x' }
      },
      async postForm() {
        return {}
      },
    })
    await assert.rejects(() => discover(ISSUER), /issuer/)
    await assert.rejects(() => discover('http://idp.example.com'), /https/)
  })
})

test.group('Single sign-on', (group) => {
  group.each.setup(() => testUtils.db().withGlobalTransaction())
  group.each.setup(() => limiter.clear())
  group.each.teardown(() => {
    useOidcTransport(null)
    settings.clearCache()
  })

  test('admins configure it; the provider is checked and the secret hidden', async ({ assert }) => {
    fakeProvider()
    const admin = await user('admin')
    const op = await configure(admin)
    assert.equal(op.status, 'succeeded', op.error ?? '')
    assert.notInclude(op.input, 's3cret')
    const stored = await settings.get<Record<string, unknown>>('sso.oidc', {})
    assert.notEqual(stored.clientSecret, 's3cret')
    assert.equal(
      JSON.parse(op.result!).redirectUri,
      `${env.get('APP_URL').replace(/\/$/, '')}/login/sso/callback`
    )

    // Only an owner may require it.
    const forced = await configure(admin, { enforce: true })
    assert.equal(forced.status, 'failed')
    const member = await user('member')
    await assert.rejects(() =>
      engine.request(
        'sso.oidc.set',
        { enabled: false, issuer: ISSUER, clientId: CLIENT },
        actorFromUser(member, 'ui')
      )
    )
  })

  test('an invited person is linked by verified email and signed in', async ({ assert }) => {
    const provider = fakeProvider()
    await configure(await user())
    const dana = await user('member', 'dana@example.com')
    const { go, to, location } = await signInWith(provider, {
      sub: 'idp-dana',
      email: 'Dana@Example.com',
      email_verified: true,
    })
    assert.equal(to.origin + to.pathname, `${ISSUER}/authorize`)
    assert.equal(to.searchParams.get('code_challenge_method'), 'S256')
    assert.equal(location, '/overview')
    const overview = await go('/overview')
    assert.equal(overview.status, 200)
    await dana.refresh()
    assert.equal(dana.ssoSubject, `${ISSUER}|idp-dana`)
    // The secret went in the Authorization header, never the form.
    const req = provider.tokenRequests[0]
    assert.match(req.headers.Authorization, /^Basic /)
    assert.notProperty(req.form, 'client_secret')

    // Later the same subject signs in even if the email changed at the provider.
    const again = await signInWith(provider, { sub: 'idp-dana', email: 'dana@new.example.com' })
    assert.equal(again.location, '/overview')
  })

  test('unknown, unverified and other-domain people are refused', async ({ assert }) => {
    const provider = fakeProvider()
    await configure(await user(), { allowedDomains: ['example.com'] })
    await user('member', 'eve@example.com')

    const unverified = await signInWith(provider, { sub: 'x1', email: 'eve@example.com' })
    assert.equal(unverified.location, '/login')
    const stranger = await signInWith(provider, {
      sub: 'x2',
      email: 'new@example.com',
      email_verified: true,
    })
    assert.equal(stranger.location, '/login')
    const outsider = await signInWith(provider, {
      sub: 'x3',
      email: 'eve@evil.com',
      email_verified: true,
    })
    assert.equal(outsider.location, '/login')
    const badCode = await signInWith(
      provider,
      { sub: 'x4', email: 'eve@example.com', email_verified: true },
      'wrong'
    )
    assert.equal(badCode.location, '/login')
    assert.isNull(await User.findBy('email', 'new@example.com'))
  })

  test('the state must match the sign-in that was started', async ({ assert }) => {
    fakeProvider()
    await configure(await user())
    const go = browser()
    await go('/login')
    await go('/login/sso')
    const { back } = await comeBack(go, 'code=good-code&state=forged')
    assert.equal(back.headers.get('location'), '/login')
  })

  test('the page the provider returns to leaves the session alone', async ({ assert }) => {
    fakeProvider()
    await configure(await user())
    const go = browser()
    await go('/login')
    await go('/login/sso')
    const { landing, next } = await comeBack(go, 'code=a%22%3E%3Cscript%3Ex&state=%26%27b')
    assert.equal(landing.status, 200)
    assert.lengthOf(landing.headers.getSetCookie(), 0)
    assert.equal(landing.headers.get('cache-control'), 'no-store')
    assert.equal(landing.headers.get('referrer-policy'), 'no-referrer')
    assert.match(landing.headers.get('content-security-policy')!, /default-src 'none'/)
    // Only our own address, with the query unable to leave the attribute.
    assert.equal(next, '/login/sso/finish?code=a%22%3E%3Cscript%3Ex&amp;state=%26%27b')
  })

  test('accounts can be created on first sign-in, with roles from groups', async ({ assert }) => {
    const provider = fakeProvider()
    await configure(await user(), {
      autoCreate: true,
      defaultRole: 'viewer',
      roleMap: [{ group: 'platform', role: 'admin' }],
    })
    const first = await signInWith(provider, {
      sub: 'new-1',
      email: 'sam@example.com',
      email_verified: true,
      name: 'Sam Lee',
      groups: ['staff'],
    })
    assert.equal(first.location, '/overview')
    const sam = await User.findByOrFail('email', 'sam@example.com')
    assert.equal(sam.role, 'viewer')
    assert.equal(sam.fullName, 'Sam Lee')

    await signInWith(provider, { sub: 'new-1', email: 'sam@example.com', groups: ['platform'] })
    await sam.refresh()
    assert.equal(sam.role, 'admin')
  })

  test('requiring it turns off passwords except for owners; MFA still applies', async ({
    assert,
  }) => {
    const provider = fakeProvider()
    const owner = await user('owner', 'boss@example.com')
    await configure(owner, { enforce: true })
    const member = await user('member', 'mo@example.com')

    const password = async (email: string) => {
      const go = browser()
      await go('/login')
      const res = await go('/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Referer': `${base()}/login` },
        body: JSON.stringify({ email, password: PASSWORD }),
      })
      return res.headers.get('location')
    }
    assert.notEqual(await password('mo@example.com'), '/overview')
    assert.equal(await password('boss@example.com'), '/overview')

    member.mfaEnabledAt = DateTime.now()
    await member.save()
    const sso = await signInWith(provider, {
      sub: 'mo',
      email: 'mo@example.com',
      email_verified: true,
    })
    assert.equal(sso.location, '/login/verify')
  })

  test('codes for one account are limited, whatever address they come from', async ({ assert }) => {
    const member = await user('member', 'mo@example.com')
    member.mfaEnabledAt = DateTime.now()
    await member.save()
    const go = browser()
    await go('/login')
    const post = (path: string, body: object, ip: string) =>
      go(path, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Accept': 'application/json',
          'X-Forwarded-For': ip,
        },
        body: JSON.stringify(body),
      })
    await post('/login', { email: 'mo@example.com', password: PASSWORD }, '198.51.100.1')
    const statuses: number[] = []
    for (let i = 1; i <= 11; i++) {
      const res = await post('/login/verify', { code: '000000' }, `203.0.113.${i}`)
      statuses.push(res.status)
    }
    assert.notInclude(statuses.slice(0, 10), 429)
    assert.equal(statuses[10], 429)
  })
})
