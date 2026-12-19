import net from 'node:net'
import type { AddressInfo } from 'node:net'
import { test } from '@japa/runner'
import { DateTime } from 'luxon'
import db from '@adonisjs/lucid/services/db'
import testUtils from '@adonisjs/core/services/test_utils'
import env from '#start/env'
import Server from '#models/server'
import Project from '#models/project'
import Domain from '#models/domain'
import AlertChannel from '#models/alert_channel'
import AlertEvent from '#models/alert_event'
import AlertRule from '#models/alert_rule'
import { channelUrl, emit, sendTest, settle } from '#services/alerts'
import { buildMessage, sendMail } from '#services/smtp'
import { type Bucket, pruneTraffic, summary } from '#services/traffic'

/** Change a panel setting for one test (values as the validated env holds them). */
const setEnv = (key: string, value: unknown) =>
  (env as unknown as { set: (k: string, v: unknown) => void }).set(key, value)

const base = () => `http://${env.get('HOST')}:${env.get('PORT')}`
const postTraffic = (token: string, buckets: unknown[]) =>
  fetch(`${base()}/agent/v1/traffic`, {
    method: 'POST',
    headers: {
      'Accept': 'application/json',
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${token}`,
    },
    body: JSON.stringify({ buckets }),
  })

async function setup() {
  const server = new Server()
  server.merge({ name: 'edge-1', enrolledAt: DateTime.now(), lastSeenAt: DateTime.now() })
  await server.save()
  const token = server.issueAgentToken()
  await server.save()
  const project = await Project.create({
    name: 'shop',
    slug: 'shop',
    repoUrl: 'https://github.com/acme/shop.git',
    branch: 'main',
    rootDir: '',
    serverId: server.id,
    webhookSecret: 'x',
  })
  await Domain.create({
    hostname: 'shop.example.com',
    serverId: server.id,
    projectId: project.id,
    upstream: '127.0.0.1:4000',
    status: 'active',
  })
  return { server, token, project }
}

const minute = (ago: number) =>
  DateTime.utc().startOf('minute').minus({ minutes: ago }).toISO({ suppressMilliseconds: true })!

function bucket(over: Partial<Bucket> = {}): Bucket {
  return {
    host: 'shop.example.com',
    minute: minute(2),
    requests: 10,
    s2xx: 7,
    s3xx: 1,
    s4xx: 1,
    s5xx: 1,
    bytes: 5000,
    totalMs: 300,
    maxMs: 80,
    pageviews: 4,
    visitors: 3,
    paths: { '/': 3, '/pricing': 1 },
    referrers: { 'news.example.org': 2 },
    samples: [
      {
        at: minute(2),
        method: 'GET',
        path: '/boom',
        status: 502,
        durationMs: 80,
        bytes: 10,
        network: '203.0.113.0/24',
        userAgent: 'Mozilla/5.0',
      },
      { at: minute(2), method: 'GET', path: '/', status: 200, durationMs: 5, bytes: 900 },
    ],
    ...over,
  }
}

/** A tiny SMTP server that accepts one message over plain TCP. */
async function fakeSmtp(opts: { refuseRcpt?: boolean } = {}) {
  const seen: { commands: string[]; messages: string[] } = { commands: [], messages: [] }
  const srv = net.createServer((sock) => {
    let buf = ''
    let inData = false
    sock.write('220 fake ESMTP\r\n')
    sock.on('data', (chunk) => {
      buf += chunk.toString('utf8')
      let i: number
      while ((i = buf.indexOf('\r\n')) >= 0) {
        const line = buf.slice(0, i)
        buf = buf.slice(i + 2)
        if (inData) {
          if (line === '.') {
            inData = false
            sock.write('250 queued\r\n')
          } else seen.messages[seen.messages.length - 1] += `${line}\n`
          continue
        }
        seen.commands.push(line)
        const verb = line.split(' ')[0].toUpperCase()
        if (verb === 'EHLO') sock.write('250-fake\r\n250-AUTH PLAIN LOGIN\r\n250 OK\r\n')
        else if (verb === 'AUTH') sock.write('235 ok\r\n')
        else if (verb === 'MAIL') sock.write('250 ok\r\n')
        else if (verb === 'RCPT')
          sock.write(opts.refuseRcpt ? '550 no such user\r\n' : '250 ok\r\n')
        else if (verb === 'DATA') {
          inData = true
          seen.messages.push('')
          sock.write('354 go\r\n')
        } else if (verb === 'QUIT') sock.end('221 bye\r\n')
        else sock.write('502 no\r\n')
      }
    })
  })
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r))
  // Never keep the test process alive if an assertion fails before close().
  srv.unref()
  const port = (srv.address() as AddressInfo).port
  return { seen, port, close: () => new Promise((r) => srv.close(r)) }
}

test.group('Request stats and analytics', (group) => {
  group.each.setup(() => testUtils.db().withGlobalTransaction())

  test('the agent sends per-minute stats; unknown hosts and stale minutes are dropped', async ({
    assert,
  }) => {
    const { token, project } = await setup()
    const res = await postTraffic(token, [
      bucket(),
      // Same minute again: counts add up instead of duplicating the row.
      bucket({ samples: [], referrers: {} }),
      bucket({ host: 'evil.example.net' }),
      bucket({ minute: DateTime.utc().minus({ days: 5 }).toISO()! }),
    ])
    assert.equal(res.status, 200)
    const body = (await res.json()) as { stored: number }
    assert.equal(body.stored, 2)

    const rows = await db.from('request_stats').select('*')
    assert.lengthOf(rows, 1)
    assert.equal(rows[0].requests, 20)
    assert.equal(rows[0].s5xx, 2)
    assert.equal(rows[0].max_ms, 80)
    assert.equal(rows[0].project_id, project.id)

    const s = await summary(project.id, 1)
    assert.equal(s.totals.requests, 20)
    assert.equal(s.totals.pageviews, 8)
    assert.equal(s.totals.visitors, 6)
    assert.equal(s.totals.avgMs, 30)
    assert.lengthOf(s.series, 60)
    assert.equal(
      s.series.reduce((n, p) => n + p.requests, 0),
      20
    )
    assert.deepEqual(s.pages[0], { value: '/', count: 6 })
    assert.deepEqual(s.referrers, [{ value: 'news.example.org', count: 2 }])
    assert.lengthOf(s.errors, 1)
    assert.equal(s.errors[0].network, '203.0.113.0/24')
    assert.lengthOf(s.recent, 1)
  })

  test('bad payloads are refused and old data is pruned', async ({ assert }) => {
    const { token, server, project } = await setup()
    const tooMany = Array.from({ length: 101 }, () => bucket())
    const many = await postTraffic(token, tooMany)
    const badHost = await postTraffic(token, [bucket({ host: 'bad host' })])
    const wrongToken = await postTraffic('ras_wrong', [bucket()])
    assert.deepEqual([many.status, badHost.status, wrongToken.status], [422, 422, 401])

    const old = DateTime.utc().minus({ days: 40 })
    await db.table('request_stats').insert({
      server_id: server.id,
      project_id: project.id,
      host: 'shop.example.com',
      at: old.toSQL({ includeOffset: false }),
      requests: 1,
    })
    await db.table('request_tops').insert({
      project_id: project.id,
      host: 'shop.example.com',
      day: old.toISODate(),
      kind: 'path',
      value: '/',
      count: 1,
    })
    await pruneTraffic()
    assert.lengthOf(await db.from('request_stats').select('id'), 0)
    assert.lengthOf(await db.from('request_tops').select('id'), 0)
  })

  test('new pages past the daily cap fold into (other)', async ({ assert }) => {
    const { token, project } = await setup()
    // Ten minutes of 100 distinct pages each fill the day's 1,000 slots.
    await postTraffic(
      token,
      Array.from({ length: 10 }, (_, m) =>
        bucket({
          minute: minute(m + 4),
          paths: Object.fromEntries(
            Array.from({ length: 100 }, (__, i) => [`/p${m * 100 + i}`, 1])
          ),
          referrers: {},
          samples: [],
        })
      )
    )
    await postTraffic(token, [
      bucket({ minute: minute(3), paths: { '/new': 5, '/p1': 2 }, referrers: {}, samples: [] }),
    ])
    const rows = await db.from('request_tops').where('kind', 'path').count('* as n')
    assert.equal(Number(rows[0].n), 1001)
    const s = await summary(project.id, 1)
    assert.deepEqual(s.pages[0], { value: '(other)', count: 5 })
  })
})

test.group('Email alerts', (group) => {
  group.each.setup(() => testUtils.db().withGlobalTransaction())
  const keys = [
    'SMTP_HOST',
    'SMTP_PORT',
    'SMTP_USER',
    'SMTP_PASSWORD',
    'SMTP_FROM',
    'SMTP_ALLOW_PLAIN',
  ] as const
  const saved = keys.map((k) => [k, env.get(k)] as const)
  group.each.teardown(() => {
    for (const [k, v] of saved) setEnv(k, v)
  })

  test('messages are built safely', ({ assert }) => {
    const msg = buildMessage(
      'a@example.com',
      'b@example.com',
      'Hi\r\nBcc: x@evil.test',
      'line\n.\n'
    )
    assert.include(msg, 'Subject: Hi Bcc: x@evil.test\r\n')
    assert.notInclude(msg, '\r\nBcc:')
    assert.include(msg, 'Content-Transfer-Encoding: base64')
    const encoded = buildMessage('a@example.com', 'b@example.com', 'Ünïcode', 'x')
    assert.include(encoded, 'Subject: =?UTF-8?B?')
  })

  test('an email channel needs SMTP settings and a valid address', async ({ assert }) => {
    setEnv('SMTP_HOST', '')
    assert.deepEqual(channelUrl('email', 'ops@example.com'), {
      error: 'Email alerts need SMTP_HOST and SMTP_FROM in the panel environment',
    })
    setEnv('SMTP_HOST', '127.0.0.1')
    setEnv('SMTP_FROM', 'alerts@example.com')
    assert.equal(channelUrl('email', ' Ops@Example.com '), 'ops@example.com')
    for (const bad of ['ops', 'a@b', 'a@example.com\r\nRCPT TO:<x@y.z>', 'a b@example.com']) {
      assert.property(channelUrl('email', bad) as object, 'error', bad)
    }
  })

  test('alerts arrive by email; plain SMTP is refused unless allowed', async ({ assert }) => {
    const smtp = await fakeSmtp()
    setEnv('SMTP_HOST', '127.0.0.1')
    setEnv('SMTP_PORT', smtp.port)
    setEnv('SMTP_FROM', 'alerts@example.com')
    setEnv('SMTP_USER', 'robot')
    setEnv('SMTP_PASSWORD', 'secret')
    setEnv('SMTP_ALLOW_PLAIN', false)

    const channel = new AlertChannel()
    channel.merge({ name: 'ops mail', kind: 'email', enabled: true })
    channel.setTarget('ops@example.com')
    await channel.save()

    // No STARTTLS offered and plain not allowed: refused before any credential is sent.
    const refused = await sendTest(channel)
    assert.match(refused ?? '', /does not offer TLS/)
    assert.notInclude(smtp.seen.commands.join('\n'), 'AUTH')

    setEnv('SMTP_ALLOW_PLAIN', true)
    assert.isNull(await sendTest(channel))
    await AlertRule.create({
      name: 'deploys',
      event: 'deploy.failed',
      channelId: channel.id,
      enabled: true,
    })
    await emit('deploy.failed', 'deployment:1', null, 'Deploy #3 of shop failed')
    await settle()

    assert.includeMembers(smtp.seen.commands, [
      'MAIL FROM:<alerts@example.com>',
      'RCPT TO:<ops@example.com>',
    ])
    assert.isTrue(smtp.seen.commands.some((c) => c.startsWith('AUTH PLAIN ')))
    assert.lengthOf(smtp.seen.messages, 2)
    const [head, encoded] = smtp.seen.messages[1].split('\n\n')
    const body = Buffer.from(encoded.replace(/\s/g, ''), 'base64').toString('utf8')
    assert.include(head, 'Subject: [RootAdmin] Alert: Deploy #3 of shop failed')
    assert.include(head, 'To: <ops@example.com>')
    assert.include(body, 'Deploy #3 of shop failed')
    const events = await AlertEvent.query().where('event', 'deploy.failed')
    assert.isOk(events[0].delivered)
    await smtp.close()
  })

  test('a refused recipient is reported as the channel error', async ({ assert }) => {
    const smtp = await fakeSmtp({ refuseRcpt: true })
    await assert.rejects(
      () =>
        sendMail(
          { host: '127.0.0.1', port: smtp.port, from: 'a@example.com', allowPlain: true },
          'nobody@example.com',
          'x',
          'y'
        ),
      /550 no such user/
    )
    await smtp.close()
  })
})
