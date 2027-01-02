import { randomUUID } from 'node:crypto'
import { test } from '@japa/runner'
import testUtils from '@adonisjs/core/services/test_utils'
import User from '#models/user'
import Operation from '#models/operation'
import Runbook from '#models/runbook'
import RunbookRun from '#models/runbook_run'
import AlertChannel from '#models/alert_channel'
import AlertRule from '#models/alert_rule'
import engine from '#services/operation_engine'
import { settings } from '#services/settings'
import { actorFromUser } from '#services/actor'
import { emit } from '#services/alerts'
import { contextFromAlert, fill, runScheduled, unknownPlaceholders } from '#services/runbooks'
import { PASSWORD } from '#tests/helpers/session'
import '#app/operations/index'

let n = 0
const human = (role = 'owner') =>
  User.create({
    email: `rb${++n}@example.com`,
    password: PASSWORD,
    role,
    kind: 'human',
    fullName: `Admin ${n}`,
  })
const bot = () =>
  User.create({
    email: `agent-rb${++n}@agents.rootadmin.invalid`,
    password: PASSWORD,
    role: 'member',
    kind: 'agent',
    fullName: `Bot ${n}`,
  })

async function run(name: string, input: Record<string, unknown>, by: User) {
  const { operation } = await engine.request(name, input, actorFromUser(by, 'ui'))
  await engine.drain()
  await operation.refresh()
  return operation
}

async function save(by: User, extra: Record<string, unknown>) {
  const op = await run(
    'runbook.set',
    { name: 'Check up', runAsId: by.id, trigger: 'manual', enabled: true, ...extra },
    by
  )
  const result = op.result ? (JSON.parse(op.result) as { runbookId: string }) : null
  return { op, runbook: result ? await Runbook.find(result.runbookId) : null }
}

async function lastRun() {
  return RunbookRun.query().orderBy('started_at', 'desc').orderBy('id', 'desc').firstOrFail()
}

test.group('Runbooks: placeholders', () => {
  test('fill, unknown names and alert subjects', ({ assert }) => {
    assert.deepEqual(
      fill({ a: '{{projectId}}', b: ['x {{ event }}'], c: 3 }, { projectId: 'p1', event: 'e' }),
      {
        a: 'p1',
        b: ['x e'],
        c: 3,
      }
    )
    assert.throws(() => fill({ a: '{{serverId}}' }, {}), /Nothing to fill \{\{serverId\}\}/)
    assert.deepEqual(unknownPlaceholders({ a: '{{nope}} {{projectId}}', b: { c: '{{env}}' } }), [
      'nope',
      'env',
    ])
    assert.deepEqual(contextFromAlert('deploy.failed', 'project:abc', 'srv', 'boom'), {
      event: 'deploy.failed',
      subject: 'project:abc',
      message: 'boom',
      serverId: 'srv',
      projectId: 'abc',
    })
  })
})

test.group('Runbooks', (group) => {
  group.each.setup(() => {
    settings.clearCache()
    return testUtils.db().withGlobalTransaction()
  })

  test('saving checks every step', async ({ assert }) => {
    const owner = await human()
    const other = await human('admin')
    const cases: [Record<string, unknown>, RegExp][] = [
      [{ steps: [{ operation: 'nope.op', input: {} }] }, /unknown operation/],
      [{ steps: [{ operation: 'runbook.run', input: {} }] }, /cannot run runbooks/],
      [
        {
          steps: [
            {
              operation: 'project.env.set',
              input: {
                projectId: '{{projectId}}',
                environment: 'production',
                key: 'A',
                value: 's',
              },
            },
          ],
        },
        /cannot hold secrets/,
      ],
      [
        { steps: [{ operation: 'project.build', input: { projectId: '{{nope}}' } }] },
        /unknown placeholder/,
      ],
      [{ steps: [{ operation: 'project.build', input: {} }] }, /Step 1 \(project.build\)/],
      [
        { steps: [{ operation: 'system.health', input: {} }], runAsId: other.id },
        /not as another person/,
      ],
      [
        {
          steps: [{ operation: 'system.health', input: {} }],
          trigger: 'schedule',
          schedule: 'often',
        },
        /cron/,
      ],
      [{ steps: [{ operation: 'system.health', input: {} }], trigger: 'alert' }, /alert rule/],
    ]
    for (const [extra, error] of cases) {
      const { op } = await save(owner, extra)
      assert.equal(op.status, 'failed', JSON.stringify(extra))
      assert.match(op.error ?? '', error)
    }
    // An agent cannot be given steps beyond its role.
    const agent = await bot()
    const { op } = await save(owner, {
      runAsId: agent.id,
      steps: [{ operation: 'audit.verify', input: {} }],
    })
    assert.equal(op.status, 'failed')
    assert.include(op.error ?? '', 'cannot run it')
    // A member cannot save runbooks at all.
    const member = await human('member')
    await assert.rejects(() => save(member, { steps: [{ operation: 'system.health', input: {} }] }))
  })

  test('a manual run goes step by step and stops at a failure', async ({ assert }) => {
    const owner = await human()
    const { runbook } = await save(owner, {
      steps: [
        { operation: 'system.health', input: {} },
        {
          operation: 'agent.policy.set',
          input: { agentId: 999999, operations: null, autoRunMaxRisk: 'none', dailyLimit: null },
        },
        { operation: 'system.health', input: {} },
      ],
    })
    const op = await run('runbook.run', { runbookId: runbook!.id }, owner)
    assert.equal(op.status, 'succeeded', op.error ?? '')
    await engine.drain()
    const r = await lastRun()
    assert.equal(r.status, 'failed')
    assert.equal(r.step, 1)
    assert.lengthOf(r.operations, 2)
    assert.match(r.error ?? '', /Step 2 \(agent.policy.set\) failed: No such AI agent/)
    const first = await Operation.findOrFail(r.operations[0])
    assert.equal(first.status, 'succeeded')
    assert.equal(first.actorId, owner.id)
    assert.equal(first.via, 'system')
  })

  test('runs as an agent obey its policy and wait for approval', async ({ assert }) => {
    const owner = await human()
    const agent = await bot()
    await run(
      'agent.policy.set',
      { agentId: agent.id, operations: null, autoRunMaxRisk: 'none', dailyLimit: null },
      owner
    )
    const { runbook } = await save(owner, {
      runAsId: agent.id,
      steps: [
        { operation: 'system.health', input: {} },
        { operation: 'system.health', input: {} },
      ],
    })
    await run('runbook.run', { runbookId: runbook!.id }, owner)
    let r = await lastRun()
    assert.equal(r.status, 'waiting')
    await engine.decide(r.operations[0], actorFromUser(owner, 'ui'), true)
    await engine.drain()
    r = await lastRun()
    assert.equal(r.status, 'waiting')
    assert.equal(r.step, 1)
    await engine.decide(r.operations[1], actorFromUser(owner, 'ui'), false)
    r = await lastRun()
    assert.equal(r.status, 'failed')
    assert.include(r.error ?? '', 'rejected')
  })

  test('a scheduled runbook starts once per due minute', async ({ assert }) => {
    const owner = await human()
    await save(owner, {
      trigger: 'schedule',
      schedule: '*/5 * * * *',
      steps: [{ operation: 'system.health', input: {} }],
    })
    const due = new Date('2026-12-13T10:15:00Z')
    assert.equal(await runScheduled(due), 1)
    assert.equal(await runScheduled(due), 0)
    assert.equal(await runScheduled(new Date('2026-12-13T10:16:00Z')), 0)
    await engine.drain()
    const done = await lastRun()
    assert.equal(done.status, 'succeeded')
  })

  test('an alert rule starts its runbook with the alert details, then cools down', async ({
    assert,
  }) => {
    const owner = await human()
    const channel = new AlertChannel()
    channel.merge({ name: 'hook', kind: 'webhook', enabled: false })
    channel.setTarget('https://example.com/hook')
    channel.rotateSecret()
    await channel.save()
    const rule = await AlertRule.create({
      name: 'Deploys',
      event: 'deploy.failed',
      channelId: channel.id,
      serverId: null,
      threshold: null,
      enabled: true,
    })
    const { op } = await save(owner, {
      trigger: 'alert',
      alertRuleId: rule.id,
      cooldownMinutes: 30,
      steps: [{ operation: 'project.build', input: { projectId: '{{projectId}}' } }],
    })
    assert.equal(op.status, 'succeeded', op.error ?? '')
    const projectId = randomUUID()
    await emit('deploy.failed', `project:${projectId}`, null, 'Deploy #3 failed')
    const r = await lastRun()
    assert.equal(r.trigger, 'alert')
    const step = await Operation.findOrFail(r.operations[0])
    assert.equal(JSON.parse(step.input).projectId, projectId)
    await engine.drain()
    await emit('deploy.failed', `project:${projectId}`, null, 'Deploy #4 failed')
    assert.lengthOf(await RunbookRun.all(), 1)
  })
})
