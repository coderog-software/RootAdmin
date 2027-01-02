import { test } from '@japa/runner'
import vine from '@vinejs/vine'
import {
  DEFAULT_AGENT_POLICY,
  denyByPolicy,
  denyDecision,
  denyRequest,
  needsApproval,
} from '#app/operations/policy'
import type { OperationDefinition } from '#app/operations/registry'
import type { Actor } from '#services/actor'
import { canonicalJson, redact } from '#services/canonical'

const def = (
  risk: OperationDefinition['risk'],
  minRole: OperationDefinition['minRole'] = 'member'
) =>
  ({
    name: 'test.op',
    version: 1,
    title: 'Test',
    description: '',
    scope: 'servers:write',
    minRole,
    risk,
    input: vine.create({}),
    fields: [],
    idempotent: true,
    run: async () => null,
  }) satisfies OperationDefinition

const human = (role = 'admin', id = 1): Actor => ({
  id,
  kind: 'human',
  name: 'Ann',
  role,
  via: 'ui',
  ip: null,
})
const agent = (role = 'admin', scopes = ['servers:write']): Actor => ({
  id: 9,
  kind: 'agent',
  name: 'Bot',
  role,
  via: 'api',
  ip: null,
  scopes,
})

test.group('Operation policy', () => {
  test('role and token scope gate requests', ({ assert }) => {
    assert.isNull(denyRequest(def('low'), human('member')))
    assert.match(denyRequest(def('low', 'admin'), human('member'))!, /admin role/)
    assert.match(denyRequest(def('low'), agent('admin', ['servers:read']))!, /servers:write/)
    assert.isNull(denyRequest(def('low'), agent()))
  })

  test('an app a person connected waits where the person would not', ({ assert }) => {
    const app: Actor = { ...human('member'), via: 'mcp', connectionId: 'c1' }
    const command = { ...def('medium'), takesCommand: true }
    assert.isFalse(needsApproval(def('medium'), app))
    assert.isTrue(needsApproval(def('high'), app))
    assert.isTrue(needsApproval(command, app))
    assert.isFalse(needsApproval(command, human('member')))
    // The person confirms their own app's request, up to their role and never critical.
    assert.isNull(denyDecision(def('high'), 1, human('member'), 2, true))
    assert.isNotNull(denyDecision(def('high'), 1, human('member'), 2))
    assert.isNotNull(denyDecision(def('high'), 1, human('member', 2), 2, true))
    assert.isNotNull(denyDecision(def('high', 'admin'), 1, human('member'), 2, true))
    assert.isNotNull(denyDecision(def('critical'), 1, human('admin'), 2, true))
    assert.isNotNull(denyDecision(def('high'), 1, app, 2, true))
  })

  test('agents need approval for high risk, everyone for critical', ({ assert }) => {
    assert.isFalse(needsApproval(def('medium'), agent()))
    assert.isFalse(needsApproval(def('high'), human()))
    assert.isTrue(needsApproval(def('high'), agent()))
    assert.isTrue(needsApproval(def('critical'), human('owner')))
  })

  test('only another human admin may approve', ({ assert }) => {
    const d = def('high')
    assert.isNull(denyDecision(d, 9, human('admin', 1), 2))
    assert.match(denyDecision(d, 9, agent(), 2)!, /people/)
    assert.match(denyDecision(d, 9, human('member', 1), 2)!, /admins/)
    assert.match(denyDecision(d, 1, human('admin', 1), 2)!, /Another admin/)
    // A sole admin can approve their own critical request.
    assert.isNull(denyDecision(def('critical'), 1, human('owner', 1), 1))
  })

  test('canonical JSON is key-order independent and redaction hides secrets', ({ assert }) => {
    assert.equal(
      canonicalJson({ b: 1, a: { d: 2, c: 3 } }),
      canonicalJson({ a: { c: 3, d: 2 }, b: 1 })
    )
    assert.deepEqual(redact({ name: 'x', password: 'p', nested: { apiKey: 'k', ok: 1 } }), {
      name: 'x',
      password: '[redacted]',
      nested: { apiKey: '[redacted]', ok: 1 },
    })
  })

  test('agent policies set the approval line, allow-list and daily limit', ({ assert }) => {
    const bot = agent('member')
    const p = (autoRunMaxRisk: 'none' | 'low' | 'medium' | 'high') => ({
      ...DEFAULT_AGENT_POLICY,
      autoRunMaxRisk,
    })
    assert.isTrue(needsApproval(def('low'), bot, p('none')))
    assert.isFalse(needsApproval(def('low'), bot, p('low')))
    assert.isTrue(needsApproval(def('medium'), bot, p('low')))
    assert.isFalse(needsApproval(def('high'), bot, p('high')))
    assert.isTrue(needsApproval(def('critical'), bot, p('high')))
    // People are not affected by agent policies.
    assert.isFalse(needsApproval(def('high'), human(), p('none')))

    const listed = { ...DEFAULT_AGENT_POLICY, operations: ['other.op'] }
    assert.match(denyByPolicy(def('low'), listed, 0)!, /does not allow test.op/)
    assert.isNull(denyByPolicy(def('low'), { ...listed, operations: ['test.op'] }, 0))
    const limited = { ...DEFAULT_AGENT_POLICY, dailyLimit: 3 }
    assert.isNull(denyByPolicy(def('low'), limited, 2))
    assert.match(denyByPolicy(def('low'), limited, 3)!, /limit of 3/)
    assert.match(denyByPolicy(def('low'), { ...DEFAULT_AGENT_POLICY, dailyLimit: 0 }, 0)!, /limit/)
  })
})
