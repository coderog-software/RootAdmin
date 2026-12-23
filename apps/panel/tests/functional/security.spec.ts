import { test } from '@japa/runner'
import { DateTime } from 'luxon'
import testUtils from '@adonisjs/core/services/test_utils'
import env from '#start/env'
import User from '#models/user'
import Server from '#models/server'
import ServerSecurity from '#models/server_security'
import Domain from '#models/domain'
import AlertChannel from '#models/alert_channel'
import AlertRule from '#models/alert_rule'
import engine from '#services/operation_engine'
import { actorFromUser } from '#services/actor'
import { type SecurityReport, findingsFor, isSource, scoreFor } from '#services/security_findings'
import '#app/operations/index'

const base = () => `http://${env.get('HOST')}:${env.get('PORT')}`
const agentApi = (path: string, token: string, init: RequestInit = {}) =>
  fetch(`${base()}/agent/v1${path}`, {
    ...init,
    headers: {
      'Accept': 'application/json',
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${token}`,
    },
  })

type AgentJob = { id: string; kind: string; args: Record<string, any> }
type Answer = { ok: true; output?: unknown } | { ok: false; error: string }

async function enrolled() {
  const server = new Server()
  server.merge({ name: 'web-1', enrolledAt: DateTime.now(), lastSeenAt: DateTime.now() })
  await server.save()
  const token = server.issueAgentToken()
  await server.save()
  return { serverId: server.id, token }
}

async function nextJob(token: string) {
  for (let i = 0; i < 20; i++) {
    const res = await agentApi('/jobs', token)
    const body = (await res.json()) as { jobs?: AgentJob[] }
    if (body.jobs?.length) return body.jobs[0]
  }
  throw new Error('no job arrived')
}

async function run(
  name: string,
  input: Record<string, unknown>,
  by: User,
  token?: string,
  answer?: Answer
) {
  const { operation } = await engine.request(name, input, actorFromUser(by, 'ui'))
  const done = engine.drain()
  let job: AgentJob | null = null
  if (answer) {
    job = await nextJob(token!)
    await agentApi(`/jobs/${job.id}`, token!, { method: 'POST', body: JSON.stringify(answer) })
  }
  await done
  await operation.refresh()
  return { operation, job }
}

let n = 0
const user = (role = 'owner') =>
  User.create({
    email: `sec${++n}@example.com`,
    password: 'a-long-passphrase-xxxxxxxxxxxxxxxxxxxxxxx',
    role,
    kind: 'human',
  })

function report(over: Partial<SecurityReport> = {}): SecurityReport {
  return {
    ssh: {
      ports: [22],
      settings: {
        permitrootlogin: 'prohibit-password',
        passwordauthentication: 'no',
        kbdinteractiveauthentication: 'no',
        permitemptypasswords: 'no',
      },
    },
    logins: { failed: 0, invalidUsers: 0, accepted: [], topFailing: [] },
    updates: { pending: 0, security: 0, securityPackages: [], rebootRequired: false },
    firewall: { available: true, active: true, defaultIncoming: 'deny', rules: [] },
    scannedAt: '2026-12-13T00:00:00Z',
    ...over,
  }
}

test.group('Security findings', () => {
  test('a well set up server has nothing to fix', ({ assert }) => {
    assert.deepEqual(findingsFor(report()), [])
    assert.equal(scoreFor([]), 100)
  })

  test('each risky setting becomes a finding, worst first', ({ assert }) => {
    const r = report({
      ssh: {
        ports: [22],
        settings: { permitrootlogin: 'yes', passwordauthentication: 'yes' },
      },
      logins: {
        failed: 150,
        invalidUsers: 20,
        accepted: [],
        topFailing: [{ ip: '203.0.113.5', count: 120 }],
      },
      updates: { pending: 4, security: 2, securityPackages: ['openssl'], rebootRequired: true },
      firewall: { available: true, active: false, defaultIncoming: 'allow', rules: [] },
    })
    const ids = findingsFor(r).map((f) => f.id)
    assert.deepEqual(ids, [
      'ssh.root_login',
      'firewall.off',
      'ssh.passwords',
      'ssh.brute_force',
      'updates.security',
      'updates.reboot',
    ])
    assert.equal(scoreFor(findingsFor(r)), 100 - 60 - 30)
    assert.include(findingsFor(r)[3].detail, '203.0.113.5 (120)')
  })

  test('firewall sources', ({ assert }) => {
    for (const ok of ['any', '203.0.113.5', '10.0.0.0/8', '2001:db8::/32'])
      assert.isTrue(isSource(ok), ok)
    for (const bad of ['', 'anywhere', '10.0.0.0/33', '1.2.3.4/8/2', 'any; rm', '::1/129'])
      assert.isFalse(isSource(bad), bad)
  })
})

test.group('Security operations', (group) => {
  group.each.setup(() => testUtils.db().withGlobalTransaction())

  test('a scan stores findings and alerts on new critical ones', async ({ assert }) => {
    const owner = await user()
    const { serverId, token } = await enrolled()
    const channel = await AlertChannel.create({
      name: 'hook',
      kind: 'webhook',
      target: 'x',
      enabled: false,
    })
    await AlertRule.create({ name: 'Security', event: 'security.issue', channelId: channel.id })
    const bad = report({
      firewall: { available: true, active: false, defaultIncoming: 'deny', rules: [] },
    })
    const { operation, job } = await run('server.security.scan', { serverId }, owner, token, {
      ok: true,
      output: bad,
    })
    assert.equal(operation.status, 'succeeded', operation.error ?? '')
    assert.equal(job!.kind, 'security.scan')
    const row = await ServerSecurity.findOrFail(serverId)
    assert.equal(row.score, 70)
    assert.deepEqual(
      row.findingList.map((f) => f.id),
      ['firewall.off']
    )
    assert.equal(JSON.parse(operation.result!).critical, 1)

    // A viewer cannot scan; scans are read-only but show who logged in.
    const viewer = await user('viewer')
    await assert.rejects(() => run('server.security.scan', { serverId }, viewer))
  })

  test('firewall rules are checked, sent to the agent and remembered', async ({ assert }) => {
    const owner = await user()
    const { serverId, token } = await enrolled()
    const bad = await run(
      'server.firewall.set',
      { serverId, rules: [{ port: 80, proto: 'tcp', from: 'any; reboot', action: 'allow' }] },
      owner
    )
    assert.equal(bad.operation.status, 'failed')
    assert.include(bad.operation.error ?? '', 'is not any, an IP address or a CIDR block')

    const rules = [
      { port: 443, proto: 'tcp', from: 'any', action: 'allow' },
      { port: 443, proto: 'tcp', from: 'any', action: 'allow' },
      { port: 22, proto: 'tcp', from: '203.0.113.5', action: 'deny' },
    ]
    const { operation, job } = await run('server.firewall.set', { serverId, rules }, owner, token, {
      ok: true,
      output: { applied: 2, removed: 0, sshPorts: [22], active: true },
    })
    assert.equal(operation.status, 'succeeded', operation.error ?? '')
    assert.equal(job!.kind, 'firewall.apply')
    assert.lengthOf(job!.args.rules, 2)
    const row = await ServerSecurity.findOrFail(serverId)
    assert.lengthOf(row.ruleList, 2)
    assert.isNotNull(row.firewallAppliedAt)

    const member = await user('member')
    await assert.rejects(() => run('server.firewall.set', { serverId, rules: [] }, member))
  })

  test('domain protection is checked, sent to Caddy through the agent, and undone on failure', async ({
    assert,
  }) => {
    const owner = await user()
    const { serverId, token } = await enrolled()
    await Domain.create({
      hostname: 'app.example.com',
      serverId,
      upstream: '127.0.0.1:3000',
      status: 'active',
    })
    await Domain.create({
      hostname: 'docs.example.com',
      serverId,
      upstream: '127.0.0.1:4000',
      status: 'active',
    })
    const wanted = {
      hostname: 'app.example.com',
      allowIps: [],
      denyIps: ['203.0.113.5', '203.0.113.5'],
      blockPaths: ['/.env', '/.git/*'],
      maxBodyMb: 10,
      securityHeaders: true,
      rateLimit: 300,
      banMinutes: 10,
    }

    const bad = await run('domain.protect.set', { ...wanted, blockPaths: ['/a b'] }, owner)
    assert.equal(bad.operation.status, 'failed')
    assert.include(bad.operation.error ?? '', 'must start with /')

    const { operation, job } = await run('domain.protect.set', wanted, owner, token, {
      ok: true,
      output: { routes: 2 },
    })
    assert.equal(operation.status, 'succeeded', operation.error ?? '')
    assert.equal(job!.kind, 'edge.apply')
    const app = job!.args.routes.find((r: any) => r.host === 'app.example.com')
    const docs = job!.args.routes.find((r: any) => r.host === 'docs.example.com')
    assert.deepEqual(app.protect, {
      denyIps: ['203.0.113.5'],
      blockPaths: ['/.env', '/.git/*'],
      maxBodyMb: 10,
      securityHeaders: true,
      rateLimit: 300,
      banMinutes: 10,
    })
    assert.notProperty(docs, 'protect')

    // When the agent refuses, the saved protection is put back.
    const failed = await run('domain.protect.set', { ...wanted, denyIps: [] }, owner, token, {
      ok: false,
      error: 'rate limits need the access log',
    })
    assert.equal(failed.operation.status, 'failed')
    const domain = await Domain.findByOrFail('hostname', 'app.example.com')
    assert.deepEqual(JSON.parse(domain.protection!).denyIps, ['203.0.113.5'])

    const bans = await run('server.edge.bans', { serverId }, owner, token, {
      ok: true,
      output: {
        bans: [{ host: 'app.example.com', ip: '203.0.113.9', until: '2026-12-13T10:10:00Z' }],
      },
    })
    assert.equal(bans.job!.kind, 'edge.bans')
    assert.equal(JSON.parse(bans.operation.result!).bans[0].ip, '203.0.113.9')

    const member = await user('member')
    await assert.rejects(() => run('domain.protect.set', wanted, member))
  })
})
