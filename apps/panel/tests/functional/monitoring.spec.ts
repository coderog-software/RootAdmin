import { createHmac } from 'node:crypto'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { test } from '@japa/runner'
import { DateTime } from 'luxon'
import testUtils from '@adonisjs/core/services/test_utils'
import env from '#start/env'
import Server from '#models/server'
import AlertChannel from '#models/alert_channel'
import AlertRule from '#models/alert_rule'
import AlertEvent from '#models/alert_event'
import MetricSample from '#models/metric_sample'
import UptimeCheck from '#models/uptime_check'
import { channelUrl, emit, settle } from '#services/alerts'
import { checkOffline, recordSample } from '#services/metrics'
import { isPrivateAddress, normalizeHttpUrl } from '#services/safe_http'
import { readFromServer } from '#services/server_jobs'
import { runCheck, summary } from '#services/uptime'
import User from '#models/user'
import engine from '#services/operation_engine'
import { actorFromUser } from '#services/actor'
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

async function enrolled(name = 'mon-1') {
  const server = new Server()
  server.merge({ name, enrolledAt: DateTime.now(), lastSeenAt: DateTime.now() })
  await server.save()
  const token = server.issueAgentToken()
  await server.save()
  return { server, token }
}

/** A local HTTP server that records requests and answers with `status()`. */
async function receiver(status: () => number = () => 200) {
  const hits: { headers: http.IncomingHttpHeaders; body: string }[] = []
  const srv = http.createServer((req, res) => {
    let body = ''
    req.on('data', (c) => (body += c))
    req.on('end', () => {
      hits.push({ headers: req.headers, body })
      res.writeHead(status()).end('ok')
    })
  })
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r))
  const url = `http://127.0.0.1:${(srv.address() as AddressInfo).port}/hook`
  return { hits, url, close: () => new Promise((r) => srv.close(r)) }
}

async function webhookChannel(url: string) {
  const channel = new AlertChannel()
  channel.merge({ name: 'ops hook', kind: 'webhook', enabled: true })
  channel.setTarget(url)
  const secret = channel.rotateSecret()
  await channel.save()
  return { channel, secret }
}

test.group('Monitoring and alerts', (group) => {
  group.each.setup(() => testUtils.db().withGlobalTransaction())

  test('heartbeats keep one sample per minute, with container stats', async ({ assert }) => {
    const { server, token } = await enrolled()
    const beat = (metrics: Record<string, unknown>) =>
      agentApi('/heartbeat', token, { method: 'POST', body: JSON.stringify({ metrics }) })
    const metrics = {
      load: [0.5, 0.4, 0.3],
      memTotalMb: 2000,
      memAvailableMb: 500,
      diskTotalGb: 100,
      diskFreeGb: 40,
      cpuPercent: 12.5,
      containers: [{ name: 'ra-shop-prod-1', cpuPercent: 1.5, memMb: 64, memPercent: 3.2 }],
    }
    const first = await beat(metrics)
    const second = await beat(metrics)
    assert.equal(first.status, 200)
    assert.equal(second.status, 200)
    const samples = await MetricSample.query().where('server_id', server.id)
    assert.lengthOf(samples, 1)
    assert.equal(samples[0].cpu, 12.5)
    assert.equal(samples[0].memPct, 75)
    assert.equal(samples[0].diskPct, 60)
    assert.equal(JSON.parse(samples[0].containers!)[0].name, 'ra-shop-prod-1')
    // The server row keeps the latest numbers but not the container list.
    await server.refresh()
    assert.notProperty(JSON.parse(server.metrics!), 'containers')

    const bad = await beat({
      containers: [{ name: 'evil; rm', cpuPercent: 1, memMb: 1, memPercent: 1 }],
    })
    assert.equal(bad.status, 422)
  })

  test('CPU alerts fire once after 5 minutes above the limit and resolve once', async ({
    assert,
  }) => {
    const { server } = await enrolled()
    const hook = await receiver()
    const { channel, secret } = await webhookChannel(hook.url)
    await AlertRule.create({
      name: 'Hot CPU',
      event: 'server.cpu',
      threshold: 80,
      channelId: channel.id,
      serverId: null,
      enabled: true,
    })
    const start = DateTime.now().minus({ minutes: 10 })
    const at = (min: number) => start.plus({ minutes: min })
    for (let i = 0; i < 7; i++) await recordSample(server, { cpuPercent: 95 }, at(i))
    await settle()
    assert.lengthOf(hook.hits, 1, 'fires once, not every minute')
    const payload = JSON.parse(hook.hits[0].body)
    assert.equal(payload.state, 'firing')
    assert.include(payload.message, 'CPU on mon-1 is 95% (limit 80%)')
    const expected = createHmac('sha256', secret).update(hook.hits[0].body).digest('hex')
    assert.equal(hook.hits[0].headers['x-rootadmin-signature'], `sha256=${expected}`)

    await recordSample(server, { cpuPercent: 20 }, at(8))
    await recordSample(server, { cpuPercent: 10 }, at(9))
    await settle()
    assert.lengthOf(hook.hits, 2)
    assert.equal(JSON.parse(hook.hits[1].body).state, 'resolved')
    const events = await AlertEvent.query().orderBy('id')
    assert.deepEqual(
      events.map((e) => [e.state, !!e.delivered]),
      [
        ['firing', true],
        ['resolved', true],
      ]
    )
    await hook.close()
  })

  test('a server that stops reporting alerts, and recovers on its next heartbeat', async ({
    assert,
  }) => {
    const { server, token } = await enrolled()
    const hook = await receiver()
    const { channel } = await webhookChannel(hook.url)
    await AlertRule.create({
      name: 'Offline',
      event: 'server.offline',
      channelId: channel.id,
      serverId: server.id,
      threshold: null,
      enabled: true,
    })
    server.lastSeenAt = DateTime.now().minus({ minutes: 10 })
    await server.save()
    await checkOffline()
    await checkOffline()
    await settle()
    assert.lengthOf(hook.hits, 1)
    assert.include(JSON.parse(hook.hits[0].body).message, 'has not reported for 10 minutes')

    await agentApi('/heartbeat', token, { method: 'POST', body: JSON.stringify({ metrics: {} }) })
    await settle()
    assert.lengthOf(hook.hits, 2)
    assert.equal(JSON.parse(hook.hits[1].body).state, 'resolved')
    await hook.close()
  })

  test('uptime checks go down after two failures and alert on changes', async ({ assert }) => {
    let code = 200
    const site = await receiver(() => code)
    const hook = await receiver()
    const { channel } = await webhookChannel(hook.url)
    await AlertRule.create({
      name: 'Site down',
      event: 'uptime.down',
      channelId: channel.id,
      serverId: null,
      threshold: null,
      enabled: true,
    })
    const check = await UptimeCheck.create({
      name: 'Shop',
      url: site.url,
      intervalSeconds: 60,
      enabled: true,
      status: 'unknown',
      failures: 0,
    })
    const firstRun = await runCheck(check)
    assert.isTrue(firstRun.ok)
    assert.equal(check.status, 'up')
    code = 503
    await runCheck(check)
    assert.equal(check.status, 'up', 'one failure is not enough')
    await runCheck(check)
    assert.equal(check.status, 'down')
    assert.equal(check.lastError, 'HTTP 503')
    code = 200
    await runCheck(check)
    assert.equal(check.status, 'up')
    await settle()
    assert.deepEqual(
      hook.hits.map((h) => JSON.parse(h.body).state),
      ['firing', 'resolved']
    )
    // Adding a check through the operation runs it once, even when it fails.
    const user = await User.create({
      email: 'dev@example.com',
      password: 'a-long-passphrase',
      role: 'member',
    })
    const { operation } = await engine.request(
      'monitor.check.set',
      { name: 'Broken', url: 'http://127.0.0.1:1/health' },
      actorFromUser(user, 'ui')
    )
    await engine.drain()
    await operation.refresh()
    assert.equal(operation.status, 'succeeded', operation.error ?? '')
    assert.isFalse(JSON.parse(operation.result!).up)

    const day = await summary(check.id, 24)
    assert.equal(day.samples, 4)
    assert.equal(day.uptime, 50)
    await site.close()
    await hook.close()
  })

  test('one-off events notify each time; channel URLs and addresses are checked', async ({
    assert,
  }) => {
    const hook = await receiver()
    const { channel } = await webhookChannel(hook.url)
    await AlertRule.create({
      name: 'Deploys',
      event: 'deploy.failed',
      channelId: channel.id,
      serverId: null,
      threshold: null,
      enabled: true,
    })
    await emit('deploy.failed', 'project:x', null, 'Deploy #3 of shop failed')
    await emit('deploy.failed', 'project:x', null, 'Deploy #4 of shop failed')
    await settle()
    assert.lengthOf(hook.hits, 2)
    await hook.close()

    assert.equal(
      channelUrl('slack', 'https://hooks.slack.com/services/T/B/x'),
      'https://hooks.slack.com/services/T/B/x'
    )
    assert.property(channelUrl('slack', 'https://evil.example.com/services/x'), 'error')
    assert.property(channelUrl('discord', 'https://discord.com/other'), 'error')
    assert.property(channelUrl('webhook', 'http://example.com/hook'), 'error')
    assert.property(channelUrl('webhook', 'https://user:pw@example.com/hook'), 'error')
    assert.isNull(normalizeHttpUrl('ftp://example.com'))
    for (const ip of [
      '127.0.0.1',
      '10.1.2.3',
      '172.20.0.1',
      '192.168.1.1',
      '169.254.169.254',
      '::1',
      'fd00::1',
      '::ffff:127.0.0.1',
      '100.64.0.1',
    ]) {
      assert.isTrue(isPrivateAddress(ip), ip)
    }
    for (const ip of ['1.1.1.1', '93.184.216.34', '2606:4700::1111']) {
      assert.isFalse(isPrivateAddress(ip), ip)
    }
  })

  test('container logs come back from the agent as live output', async ({ assert }) => {
    const { server, token } = await enrolled()
    const reading = readFromServer(server.id, 'container.logs', {
      name: 'ra-shop-prod-1',
      tail: 500,
    })
    let job: { id: string; kind: string; args: Record<string, unknown> } | undefined
    for (let i = 0; i < 20 && !job; i++) {
      const res = await agentApi('/jobs', token)
      const body = (await res.json()) as { jobs: (typeof job)[] }
      job = body.jobs[0]
    }
    assert.equal(job!.kind, 'container.logs')
    assert.deepEqual(job!.args, { name: 'ra-shop-prod-1', tail: 500 })
    await agentApi(`/jobs/${job!.id}/log`, token, {
      method: 'POST',
      body: JSON.stringify({ text: '2026-12-12T10:00:00Z  listening on :3000\n' }),
    })
    await agentApi(`/jobs/${job!.id}`, token, {
      method: 'POST',
      body: JSON.stringify({ ok: true, output: { bytes: 40 } }),
    })
    assert.equal(await reading, '2026-12-12T10:00:00Z  listening on :3000\n')
  })
})
