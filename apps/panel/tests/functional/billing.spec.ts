import { test } from '@japa/runner'
import { DateTime } from 'luxon'
import testUtils from '@adonisjs/core/services/test_utils'
import env from '#start/env'
import User from '#models/user'
import Customer from '#models/customer'
import Package from '#models/package'
import Reseller from '#models/reseller'
import LoginLink from '#models/login_link'
import '#app/operations/index'

/** M17 part 4: what the WHMCS module does, over the REST API. */

const base = () => `http://${env.get('HOST')}:${env.get('PORT')}`

function browser() {
  const jar = new Map<string, string>()
  return async (path: string, init: RequestInit = {}) => {
    const res = await fetch(`${base()}${path}`, {
      ...init,
      redirect: 'manual',
      headers: {
        Accept: 'text/html',
        ...(init.headers as Record<string, string>),
        Cookie: [...jar].map(([k, v]) => `${k}=${v}`).join('; '),
        ...(jar.has('XSRF-TOKEN')
          ? { 'X-XSRF-TOKEN': decodeURIComponent(jar.get('XSRF-TOKEN')!) }
          : {}),
      },
    })
    for (const c of res.headers.getSetCookie()) {
      const [pair] = c.split(';')
      const i = pair.indexOf('=')
      jar.set(pair.slice(0, i), pair.slice(i + 1))
    }
    return res
  }
}

const status = async (pending: Promise<{ http: number }>) => {
  const r = await pending
  return r.http
}
const location = async (pending: Promise<Response>) => {
  const r = await pending
  return r.headers.get('location')
}

let n = 0
async function api(role: string, scopes = ['customers:write', 'customers:read']) {
  const user = await User.create({
    email: `whmcs${++n}@billing.example`,
    password: 'a-long-passphrase',
    role,
  })
  const created = await User.accessTokens.create(user, scopes)
  const token = created.value!.release()
  const headers = {
    'Authorization': `Bearer ${token}`,
    'Accept': 'application/json',
    'Content-Type': 'application/json',
  }
  return {
    op: async (name: string, input: Record<string, unknown>) => {
      const res = await fetch(`${base()}/api/v1/operations?wait=10`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ name, input }),
      })
      const body = (await res.json()) as any
      return { http: res.status, ...body }
    },
    link: async (ref: string) => {
      const res = await fetch(`${base()}/api/v1/billing/login-links`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ ref }),
      })
      const body = (await res.json()) as any
      return { http: res.status, body }
    },
  }
}

async function world() {
  await Package.create({ name: 'Starter', maxProjects: 1 })
  await Package.create({ name: 'Business', maxProjects: 5 })
  const reseller = await Reseller.create({ name: 'Northwind', status: 'active' })
  await Package.create({ name: 'Basic', resellerId: reseller.id })
  // A reseller's customer with the same billing reference: never reached by billing.
  const theirs = await Package.findByOrFail('name', 'Basic')
  await Customer.create({
    name: 'Theirs',
    packageId: theirs.id,
    resellerId: reseller.id,
    externalRef: 'whmcs:7',
    status: 'active',
  })
}

test.group('Billing system accounts (M17 part 4)', (group) => {
  group.each.setup(() => testUtils.db().withGlobalTransaction())

  test('WHMCS lifecycle: create, change package, suspend, password, terminate', async ({
    assert,
  }) => {
    await world()
    const whmcs = await api('admin')
    const created = await whmcs.op('billing.account.set', {
      ref: 'whmcs:7',
      package: 'Starter',
      name: 'Acme Ltd',
      email: 'Owner@Acme.example',
      password: 'first-password-123',
    })
    assert.equal(created.data.status, 'succeeded', created.data.error)
    assert.equal(created.data.input.password, '[hidden]')
    assert.isTrue(created.data.result.created)
    assert.equal(created.data.result.package, 'Starter')
    const customer = await Customer.findOrFail(created.data.result.id)
    assert.isNull(customer.resellerId)
    const person = await User.findByOrFail('email', 'owner@acme.example')
    assert.equal(person.role, 'customer')
    assert.equal(person.customerId, customer.id)
    await User.verifyCredentials('owner@acme.example', 'first-password-123')

    // Upgrade: same reference, new package. No second person.
    const upgraded = await whmcs.op('billing.account.set', {
      ref: 'whmcs:7',
      package: 'Business',
      name: 'Acme Ltd',
      email: 'owner@acme.example',
    })
    assert.equal(upgraded.data.status, 'succeeded', upgraded.data.error)
    assert.isFalse(upgraded.data.result.created)
    assert.equal(upgraded.data.result.package, 'Business')
    assert.lengthOf(await User.query().where('customer_id', customer.id), 1)

    const suspended = await whmcs.op('billing.account.suspend', {
      ref: 'whmcs:7',
      reason: 'Overdue',
    })
    assert.equal(suspended.data.status, 'succeeded', suspended.data.error)
    await customer.refresh()
    assert.equal(customer.status, 'suspended')
    await whmcs.op('billing.account.unsuspend', { ref: 'whmcs:7' })
    await customer.refresh()
    assert.equal(customer.status, 'active')

    const pw = await whmcs.op('billing.account.password', {
      ref: 'whmcs:7',
      password: 'second-password-456',
    })
    assert.equal(pw.data.status, 'succeeded', pw.data.error)
    await User.verifyCredentials('owner@acme.example', 'second-password-456')

    const got = await whmcs.op('billing.account.get', { ref: 'whmcs:7' })
    assert.equal(got.data.result.person, 'owner@acme.example')

    const ended = await whmcs.op('billing.account.terminate', { ref: 'whmcs:7' })
    assert.equal(ended.data.status, 'succeeded', ended.data.error)
    await customer.refresh()
    await person.refresh()
    assert.equal(customer.status, 'terminated')
    assert.isNotNull(person.disabledAt)
    // Data is kept: the record is still there for staff.
    assert.isNotNull(await Customer.find(customer.id))

    const again = await whmcs.op('billing.account.set', {
      ref: 'whmcs:7',
      package: 'Starter',
      name: 'Acme Ltd',
      email: 'owner@acme.example',
    })
    assert.equal(again.data.status, 'failed')
    assert.match(again.data.error, /terminated/)
    const back = await whmcs.op('billing.account.unsuspend', { ref: 'whmcs:7' })
    assert.equal(back.data.status, 'failed')
  })

  test('resellers, and what billing may not do', async ({ assert }) => {
    await world()
    const staff = await User.create({
      email: 'staff@provider.example',
      password: 'a-long-passphrase',
      role: 'member',
    })
    const whmcs = await api('admin')

    const reseller = await whmcs.op('billing.account.set', {
      ref: 'whmcs:8',
      kind: 'reseller',
      package: 'Business',
      name: 'Eastwind',
      email: 'ops@eastwind.example',
    })
    assert.equal(reseller.data.status, 'succeeded', reseller.data.error)
    const ops = await User.findByOrFail('email', 'ops@eastwind.example')
    assert.equal(ops.role, 'reseller')
    assert.isNotNull(ops.resellerId)

    // Not a customer now.
    const wrongKind = await whmcs.op('billing.account.set', {
      ref: 'whmcs:8',
      package: 'Business',
      name: 'Eastwind',
      email: 'ops@eastwind.example',
    })
    assert.match(wrongKind.data.error, /is a reseller/)
    // A staff email can never become a customer's person.
    const stolen = await whmcs.op('billing.account.set', {
      ref: 'whmcs:9',
      package: 'Starter',
      name: 'Evil',
      email: staff.email,
    })
    assert.match(stolen.data.error, /already signs in/)
    await staff.refresh()
    assert.isNull(staff.customerId)
    // Only the provider's packages.
    const theirs = await whmcs.op('billing.account.set', {
      ref: 'whmcs:10',
      package: 'Basic',
      name: 'X',
      email: 'x@x.example',
    })
    assert.match(theirs.data.error, /No package is named Basic/)
    // A reseller's own customer with a matching reference is not a billing account.
    const hidden = await whmcs.op('billing.account.get', { ref: 'whmcs:11' })
    assert.equal(hidden.data.status, 'failed')
    // Short passwords are refused before anything runs.
    const weak = await whmcs.op('billing.account.password', { ref: 'whmcs:8', password: 'short' })
    assert.equal(weak.http, 422)

    // A member's token cannot manage accounts or make links.
    const member = await api('member')
    const denied = await member.op('billing.account.get', { ref: 'whmcs:8' })
    assert.equal(denied.http, 403)
    assert.equal(await status(member.link('whmcs:8')), 403)
    // An admin token without customers:write cannot make links.
    const reader = await api('admin', ['customers:read'])
    assert.equal(await status(reader.link('whmcs:8')), 403)
  })

  test('sign-in links work once, for a minute, for the account person only', async ({ assert }) => {
    await world()
    const whmcs = await api('admin')
    await whmcs.op('billing.account.set', {
      ref: 'whmcs:20',
      package: 'Starter',
      name: 'Beta',
      email: 'beta@beta.example',
    })
    const made = await whmcs.link('whmcs:20')
    assert.equal(made.http, 201)
    const path = new URL(made.body.data.url).pathname
    assert.match(path, /^\/login\/link\/[A-Za-z0-9_-]{40,}$/)
    // Only the hash is stored.
    const token = path.split('/').pop()!
    assert.isNull(await LoginLink.findBy('token_hash', token))

    const go = browser()
    // Opening the page (a link preview) does not use the link.
    const page = await go(path)
    assert.equal(page.status, 200)
    assert.include(await page.text(), 'beta@beta.example')
    const page2 = await go(path)
    assert.equal(page2.status, 200)
    const used = await go(path, { method: 'POST' })
    assert.equal(used.status, 302)
    assert.equal(used.headers.get('location'), '/portal')
    const portal = await go('/portal')
    assert.equal(portal.status, 200)

    // Twice: refused.
    const other = browser()
    await other('/login')
    const replay = await other(path, { method: 'POST' })
    assert.equal(replay.headers.get('location'), '/login')

    // Expired: refused.
    const late = await whmcs.link('whmcs:20')
    const latePath = new URL(late.body.data.url).pathname
    await LoginLink.query().update({ expires_at: DateTime.now().minus({ minutes: 1 }).toSQL() })
    const third = browser()
    await third('/login')
    assert.equal(await location(third(latePath)), '/login')
    assert.equal(await location(third(latePath, { method: 'POST' })), '/login')

    // Two-factor still applies.
    const person = await User.findByOrFail('email', 'beta@beta.example')
    person.mfaEnabledAt = DateTime.now()
    await person.save()
    const mfa = await whmcs.link('whmcs:20')
    const fourth = browser()
    await fourth('/login')
    const held = await fourth(new URL(mfa.body.data.url).pathname, { method: 'POST' })
    assert.equal(held.headers.get('location'), '/login/verify')
    assert.equal(await location(fourth('/portal')), '/login')

    // No links for unknown or terminated accounts.
    assert.equal(await status(whmcs.link('whmcs:404')), 422)
    await whmcs.op('billing.account.terminate', { ref: 'whmcs:20' })
    assert.equal(await status(whmcs.link('whmcs:20')), 422)
  })
})
