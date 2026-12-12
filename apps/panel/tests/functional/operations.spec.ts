import { test } from '@japa/runner'
import vine from '@vinejs/vine'
import db from '@adonisjs/lucid/services/db'
import testUtils from '@adonisjs/core/services/test_utils'
import env from '#start/env'
import User from '#models/user'
import Operation from '#models/operation'
import engine from '#services/operation_engine'
import { AuditLog } from '#services/audit_log'
import { actorFromUser } from '#services/actor'
import { maintenanceMode, settings } from '#services/settings'
import { defineOperation } from '#app/operations/registry'
import '#app/operations/index'

// Test-only operations.
let flakyCalls = 0
defineOperation({
  name: 'test.flaky',
  version: 1,
  title: 'Flaky',
  description: 'Fails once, then works',
  scope: 'servers:write',
  minRole: 'member',
  risk: 'low',
  input: vine.create({}),
  fields: [],
  idempotent: true,
  maxAttempts: 3,
  async run() {
    flakyCalls++
    if (flakyCalls === 1) throw new Error('temporary glitch')
    return { ok: true }
  },
})
defineOperation({
  name: 'test.secret',
  version: 1,
  title: 'Secret',
  description: 'Echoes whether it got the secret',
  scope: 'servers:write',
  minRole: 'member',
  risk: 'low',
  input: vine.create({ password: vine.string() }),
  fields: [{ name: 'password', label: 'Password', type: 'text', sensitive: true }],
  idempotent: false,
  async run(input: { password: string }) {
    return { length: input.password.length }
  },
})

const base = () => `http://${env.get('HOST')}:${env.get('PORT')}`
const api = (path: string, token: string, init: RequestInit = {}) =>
  fetch(`${base()}/api/v1${path}`, {
    ...init,
    headers: {
      'Accept': 'application/json',
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${token}`,
      ...(init.headers ?? {}),
    },
  })

let n = 0
async function person(role = 'admin') {
  return User.create({ email: `p${++n}@example.com`, password: 'a-long-passphrase', role })
}
async function bot(role = 'admin') {
  return User.create({
    email: `bot${++n}@agents.rootadmin.invalid`,
    password: 'x'.repeat(40),
    kind: 'agent',
    role,
  })
}
async function tokenFor(u: User, scopes: string[]) {
  const token = await User.accessTokens.create(u, scopes)
  return token.value!.release()
}

test.group('Operation engine', (group) => {
  group.each.setup(() => {
    settings.clearCache()
    return testUtils.db().withGlobalTransaction()
  })

  test('low-risk operations queue, run and record a result', async ({ assert }) => {
    const ann = await person('viewer')
    const { operation } = await engine.request('system.health', {}, actorFromUser(ann, 'ui'))
    assert.equal(operation.status, 'queued')
    await engine.drain()
    await operation.refresh()
    assert.equal(operation.status, 'succeeded')
    assert.property(JSON.parse(operation.result!), 'uptimeSeconds')
  })

  test('roles are enforced and denials are audited', async ({ assert }) => {
    const viewer = await person('viewer')
    await assert.rejects(
      () =>
        engine.request('system.maintenance.set', { enabled: true }, actorFromUser(viewer, 'ui')),
      /admin role/
    )
    const denied = await db.from('audit_events').where('outcome', 'denied').first()
    assert.equal(denied.action, 'system.maintenance.set')
  })

  test('high-risk agent requests wait for another person to approve', async ({ assert }) => {
    const owner = await person('owner')
    const admin = await person('admin')
    const agent = await bot('admin')
    const agentActor = { ...actorFromUser(agent, 'api'), scopes: ['servers:write'] }

    const { operation } = await engine.request(
      'system.maintenance.set',
      { enabled: true, message: 'Upgrading' },
      agentActor
    )
    assert.equal(operation.status, 'awaiting_approval')
    await engine.drain()
    const before = await maintenanceMode()
    assert.isFalse(before.enabled)

    await assert.rejects(() => engine.decide(operation.id, agentActor, true), /people/)
    await engine.decide(operation.id, actorFromUser(admin, 'ui'), true, 'go')
    await assert.rejects(
      () => engine.decide(operation.id, actorFromUser(owner, 'ui'), true),
      /not waiting/
    )
    await engine.drain()
    await operation.refresh()
    assert.equal(operation.status, 'succeeded')
    assert.equal(operation.decidedById, admin.id)
    assert.deepEqual(await maintenanceMode(), { enabled: true, message: 'Upgrading' })
  })

  test('failed idempotent operations retry with backoff', async ({ assert }) => {
    flakyCalls = 0
    const ann = await person('member')
    const { operation } = await engine.request('test.flaky', {}, actorFromUser(ann, 'ui'))
    await engine.drain()
    await operation.refresh()
    assert.equal(operation.status, 'queued')
    assert.equal(operation.error, 'temporary glitch')
    assert.isNotNull(operation.runAfter)

    await Operation.query().where('id', operation.id).update({ runAfter: null })
    await engine.drain()
    await operation.refresh()
    assert.equal(operation.status, 'succeeded')
    assert.equal(operation.attempts, 2)
  })

  test('sensitive input is encrypted at rest but reaches the handler', async ({ assert }) => {
    const ann = await person('member')
    const { operation } = await engine.request(
      'test.secret',
      { password: 'hunter2-hunter2' },
      actorFromUser(ann, 'ui')
    )
    assert.notInclude(operation.input, 'hunter2')
    await engine.drain()
    await operation.refresh()
    assert.deepEqual(JSON.parse(operation.result!), { length: 15 })
  })

  test('a restart requeues idempotent work and parks the rest', async ({ assert }) => {
    const ann = await person('member')
    const actor = actorFromUser(ann, 'ui')
    const { operation: safe } = await engine.request('system.health', {}, actor)
    const { operation: unsafe } = await engine.request('test.secret', { password: 'x' }, actor)
    await Operation.query()
      .whereIn('id', [safe.id, unsafe.id])
      .update({ status: 'running', attempts: 1 })

    assert.equal(await engine.recover(), 2)
    await safe.refresh()
    await unsafe.refresh()
    assert.equal(safe.status, 'queued')
    assert.equal(unsafe.status, 'needs_recovery')
  })

  test('the audit chain detects edits and deletions', async ({ assert }) => {
    const ann = await person('admin')
    for (const action of ['a.one', 'a.two', 'a.three']) {
      await AuditLog.record({ actor: actorFromUser(ann, 'ui'), action, outcome: 'success' })
    }
    const intact = await AuditLog.verify()
    assert.isTrue(intact.ok)
    assert.equal(intact.checked, 3)

    const second = await db.from('audit_events').where('action', 'a.two').first()
    await db.from('audit_events').where('id', second.id).update({ outcome: 'failure' })
    const edited = await AuditLog.verify()
    assert.isFalse(edited.ok)
    assert.equal(edited.brokenAt, second.id)

    await db.from('audit_events').where('id', second.id).delete()
    const deleted = await AuditLog.verify()
    assert.isFalse(deleted.ok)
  })
})

test.group('Operations API', (group) => {
  group.each.setup(() => {
    settings.clearCache()
    return testUtils.db().withGlobalTransaction()
  })

  test('the catalog lists only what the token may run', async ({ assert }) => {
    const agent = await bot('admin')
    const res = await api('/operations/catalog', await tokenFor(agent, ['servers:read']))
    const body = (await res.json()) as { data: { name: string }[] }
    const names = body.data.map((d) => d.name)
    assert.include(names, 'system.health')
    assert.notInclude(names, 'system.maintenance.set')
  })

  test('requests return 202, replay with the same Idempotency-Key, and conflict on change', async ({
    assert,
  }) => {
    const agent = await bot('member')
    const token = await tokenFor(agent, ['servers:read', 'servers:write'])
    const post = (input: object) =>
      api('/operations', token, {
        method: 'POST',
        headers: { 'Idempotency-Key': 'health-check-0001' },
        body: JSON.stringify({ name: 'system.health', input }),
      })

    const first = await post({})
    assert.equal(first.status, 202)
    const { data } = (await first.json()) as { data: { id: string; status: string } }
    assert.equal(data.status, 'queued')

    const again = await post({})
    assert.equal(again.status, 200)
    assert.equal(((await again.json()) as { data: { id: string } }).data.id, data.id)

    const show = await api(`/operations/${data.id}`, token)
    assert.equal(show.status, 200)

    const conflict = await api('/operations', token, {
      method: 'POST',
      headers: { 'Idempotency-Key': 'health-check-0001' },
      body: JSON.stringify({ name: 'test.flaky', input: {} }),
    })
    assert.equal(conflict.status, 409)
  })

  test('missing scopes and unknown operations are refused', async ({ assert }) => {
    const agent = await bot('admin')
    const token = await tokenFor(agent, ['servers:read'])
    const write = await api('/operations', token, {
      method: 'POST',
      body: JSON.stringify({ name: 'system.maintenance.set', input: { enabled: true } }),
    })
    assert.equal(write.status, 403)
    const unknown = await api('/operations', token, {
      method: 'POST',
      body: JSON.stringify({ name: 'nope.nothing', input: {} }),
    })
    assert.equal(unknown.status, 404)
    const list = await api('/operations', token)
    assert.equal(list.status, 403)
  })

  test('agent writes through the API wait for approval', async ({ assert }) => {
    const agent = await bot('admin')
    const token = await tokenFor(agent, ['servers:write', 'operations:read'])
    const res = await api('/operations', token, {
      method: 'POST',
      body: JSON.stringify({ name: 'system.maintenance.set', input: { enabled: true } }),
    })
    assert.equal(res.status, 202)
    const { data } = (await res.json()) as { data: { status: string; requiresApproval: boolean } }
    assert.equal(data.status, 'awaiting_approval')
    assert.isTrue(data.requiresApproval)
    const list = await api('/operations?status=awaiting_approval', token)
    assert.lengthOf(((await list.json()) as { data: unknown[] }).data, 1)
  })
})
