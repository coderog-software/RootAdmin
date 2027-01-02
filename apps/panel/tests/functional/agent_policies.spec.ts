import { randomUUID } from 'node:crypto'
import { test } from '@japa/runner'
import testUtils from '@adonisjs/core/services/test_utils'
import User from '#models/user'
import AuditEvent from '#models/audit_event'
import AgentPolicy from '#models/agent_policy'
import engine from '#services/operation_engine'
import { settings } from '#services/settings'
import { actorFromUser } from '#services/actor'
import { OperationError } from '#app/operations/errors'
import { listTools } from '#app/mcp/tools'
import { PASSWORD, pageFrom, signIn } from '#tests/helpers/session'
import '#app/operations/index'

let n = 0
const human = (role: string) =>
  User.create({
    email: `ap${++n}@example.com`,
    password: PASSWORD,
    role,
    kind: 'human',
    fullName: `Admin ${n}`,
  })
const bot = () =>
  User.create({
    email: `agent-${++n}@agents.rootadmin.invalid`,
    password: PASSWORD,
    role: 'member',
    kind: 'agent',
    fullName: `Bot ${n}`,
  })

async function setPolicy(by: User, agent: User, policy: Record<string, unknown>) {
  const { operation } = await engine.request(
    'agent.policy.set',
    { agentId: agent.id, operations: null, autoRunMaxRisk: 'medium', dailyLimit: null, ...policy },
    actorFromUser(by, 'ui')
  )
  await engine.drain()
  await operation.refresh()
  return operation
}

const ask = (agent: User, name: string, input: Record<string, unknown> = {}) =>
  engine.request(name, input, actorFromUser(agent, 'mcp')).then((r) => r.operation)

test.group('Agent policies', (group) => {
  group.each.setup(() => {
    settings.clearCache()
    return testUtils.db().withGlobalTransaction()
  })

  test('without a policy, agents keep the default: high risk waits for approval', async ({
    assert,
  }) => {
    const agent = await bot()
    const low = await ask(agent, 'system.health')
    assert.equal(low.status, 'queued')
    const high = await ask(agent, 'project.delete', { projectId: randomUUID() })
    assert.equal(high.status, 'awaiting_approval')
  })

  test('the approval line moves with the policy', async ({ assert }) => {
    const owner = await human('owner')
    const agent = await bot()
    const set = await setPolicy(owner, agent, { autoRunMaxRisk: 'none' })
    assert.equal(set.status, 'succeeded', set.error ?? '')
    const low = await ask(agent, 'system.health')
    assert.equal(low.status, 'awaiting_approval')

    await setPolicy(owner, agent, { autoRunMaxRisk: 'high' })
    const high = await ask(agent, 'project.delete', { projectId: randomUUID() })
    assert.equal(high.status, 'queued')
    // People are unaffected.
    const { operation } = await engine.request('system.health', {}, actorFromUser(owner, 'ui'))
    assert.equal(operation.status, 'queued')
  })

  test('the allow-list refuses other operations and audits the refusal', async ({ assert }) => {
    const owner = await human('owner')
    const agent = await bot()
    await setPolicy(owner, agent, { operations: ['system.health'] })
    const ok = await ask(agent, 'system.health')
    assert.equal(ok.status, 'queued')
    await assert.rejects(
      () => ask(agent, 'server.ping', { serverId: randomUUID() }),
      /does not allow server.ping/
    )
    const denied = await AuditEvent.query()
      .where('actor_id', agent.id)
      .where('outcome', 'denied')
      .firstOrFail()
    assert.equal(denied.action, 'server.ping')

    const tools = listTools(actorFromUser(agent, 'mcp'), await AgentPolicy.for(agent.id))
    const names = tools.map((t) => t.name)
    assert.include(names, 'system_health')
    assert.notInclude(names, 'server_ping')
  })

  test('the daily limit counts the last 24 hours', async ({ assert }) => {
    const owner = await human('owner')
    const agent = await bot()
    await setPolicy(owner, agent, { dailyLimit: 2 })
    await ask(agent, 'system.health')
    await ask(agent, 'system.health')
    try {
      await ask(agent, 'system.health')
      assert.fail('expected a refusal')
    } catch (error) {
      assert.instanceOf(error, OperationError)
      assert.match((error as Error).message, /limit of 2 operations/)
    }
  })

  test('only admins set policies, for agents only, with known operations', async ({ assert }) => {
    const owner = await human('owner')
    const member = await human('member')
    const agent = await bot()
    await assert.rejects(() => setPolicy(member, agent, {}), /admin/)
    await assert.rejects(() => setPolicy(agent, agent, {}), /admin/)
    const unknown = await setPolicy(owner, agent, { operations: ['nope.nothing'] })
    assert.equal(unknown.status, 'failed')
    assert.include(unknown.error ?? '', 'Unknown operations')
    const notAgent = await setPolicy(owner, member, {})
    assert.equal(notAgent.status, 'failed')
    const ok = await setPolicy(owner, agent, {
      operations: ['system.health', 'project.deploy'],
      autoRunMaxRisk: 'low',
      dailyLimit: 50,
    })
    assert.equal(ok.status, 'succeeded')
    assert.deepEqual(await AgentPolicy.for(agent.id), {
      operations: ['project.deploy', 'system.health'],
      autoRunMaxRisk: 'low',
      dailyLimit: 50,
    })
  })
})

test.group('Approvals inbox and agent pages', (group) => {
  group.each.setup(() => {
    settings.clearCache()
    return testUtils.db().truncate()
  })

  test('admins see waiting requests and agent activity; members do not', async ({ assert }) => {
    const owner = await human('owner')
    const member = await human('member')
    const agent = await bot()
    const waiting = await ask(agent, 'project.delete', { projectId: randomUUID() })
    const api = await signIn(owner)
    const html = { Accept: 'text/html' }
    const res = await api('GET', '/approvals', undefined, html)
    assert.equal(res.status, 200)
    const inbox = pageFrom(res.body)
    assert.equal(inbox.component, 'approvals/index')
    assert.equal(inbox.props.approvals, 1)
    assert.equal(inbox.props.waiting[0].id, waiting.id)
    assert.isTrue(inbox.props.waiting[0].canDecide)

    const res2 = await api('GET', `/agents/${agent.id}`, undefined, html)
    assert.equal(res2.status, 200)
    const page = pageFrom(res2.body)
    assert.equal(page.props.stats.waiting, 1)
    assert.equal(page.props.operations[0].name, 'project.delete')

    const other = await signIn(member)
    const blocked = await other('GET', '/approvals', undefined, html)
    assert.notEqual(blocked.status, 200)
    const home = await other('GET', '/overview', undefined, html)
    assert.isNull(pageFrom(home.body).props.approvals)
  })
})
