import { test } from '@japa/runner'
import { DateTime } from 'luxon'
import testUtils from '@adonisjs/core/services/test_utils'
import User from '#models/user'
import Server from '#models/server'
import Project from '#models/project'
import Build from '#models/build'
import Deployment from '#models/deployment'
import AlertChannel from '#models/alert_channel'
import AlertRule from '#models/alert_rule'
import AlertEvent from '#models/alert_event'
import engine from '#services/operation_engine'
import { actorFromUser } from '#services/actor'
import { settings } from '#services/settings'
import { settle } from '#services/alerts'
import { type Transport, cvss3, toAdvisory, useTransport } from '#services/osv'
import { parseInventory, recordInventory, scanBuild } from '#services/vuln_scan'
import '#app/operations/index'

let n = 0
const user = (role = 'owner') =>
  User.create({
    email: `scan${++n}@example.com`,
    password: 'a-long-passphrase-xxxxxxxxxxxxxxxxxxxxxxx',
    role,
    kind: 'human',
  })

async function run(name: string, input: Record<string, unknown>, by: User) {
  const { operation } = await engine.request(name, input, actorFromUser(by, 'ui'))
  await engine.drain()
  await operation.refresh()
  return operation
}

const advisories: Record<string, unknown> = {
  'GHSA-lodash': {
    id: 'GHSA-lodash',
    aliases: ['CVE-2021-23337'],
    summary: 'Command injection in lodash',
    database_specific: { severity: 'HIGH' },
    affected: [
      {
        package: { ecosystem: 'npm', name: 'lodash' },
        ranges: [{ events: [{ introduced: '0' }, { fixed: '4.17.21' }] }],
      },
    ],
  },
  'DEBIAN-CVE-2024-1': {
    id: 'DEBIAN-CVE-2024-1',
    details: 'Buffer overflow in openssl.\nMore text.',
    severity: [{ type: 'CVSS_V3', score: 'CVSS:3.1/AV:N/AC:L/PR:N/UI:N/S:U/C:H/I:H/A:H' }],
    affected: [
      {
        package: { ecosystem: 'Debian:12', name: 'openssl' },
        ranges: [{ events: [{ introduced: '0' }, { fixed: '3.0.13-1~deb12u1' }] }],
      },
    ],
  },
  'OSV-unrated': { id: 'OSV-unrated', summary: 'Something' },
}

function fakeOsv(map: Record<string, string[]>) {
  const sent: unknown[] = []
  const t: Transport = {
    async post(...[, body]) {
      sent.push(body)
      const queries = (body as { queries: { package: { name: string }; version: string }[] })
        .queries
      return {
        results: queries.map((q) => ({
          vulns: (map[`${q.package.name}@${q.version}`] ?? []).map((id) => ({ id })),
        })),
      }
    },
    async get(path) {
      const id = decodeURIComponent(path.split('/').pop()!)
      if (!advisories[id]) throw new Error('404')
      return advisories[id]
    },
  }
  useTransport(t)
  return sent
}

async function projectWithBuild(
  inventory: unknown = {
    lockfiles: ['package-lock.json'],
    app: [
      ['npm', 'lodash', '4.17.20'],
      ['npm', 'left-pad', '1.3.0'],
    ],
    os: 'debian 12',
    osPackages: [['Debian:12', 'openssl', '3.0.11-1~deb12u2']],
  }
) {
  const server = new Server()
  server.merge({ name: 'web-1', enrolledAt: DateTime.now(), lastSeenAt: DateTime.now() })
  await server.save()
  const project = new Project()
  project.merge({
    name: 'Shop',
    slug: `shop-${++n}`,
    webhookSecret: 'x'.repeat(40),
    repoUrl: 'https://github.com/acme/shop.git',
    branch: 'main',
    serverId: server.id,
  })
  await project.save()
  const build = await Build.create({
    projectId: project.id,
    number: 1,
    status: 'succeeded',
    trigger: 'manual',
    branch: 'main',
    image: 'rootadmin/shop:1',
    inventory: inventory ? JSON.stringify(parseInventory(inventory)) : null,
  })
  return { server, project, build }
}

test.group('Vulnerability scoring', () => {
  test('CVSS v3 base scores', ({ assert }) => {
    assert.equal(cvss3('CVSS:3.1/AV:N/AC:L/PR:N/UI:N/S:U/C:H/I:H/A:H'), 9.8)
    assert.equal(cvss3('CVSS:3.1/AV:N/AC:L/PR:N/UI:R/S:C/C:L/I:L/A:N'), 6.1)
    assert.equal(cvss3('CVSS:3.0/AV:L/AC:L/PR:L/UI:N/S:U/C:H/I:N/A:N'), 5.5)
    assert.equal(cvss3('CVSS:3.1/AV:N/AC:L/PR:N/UI:N/S:U/C:N/I:N/A:N'), 0)
    assert.isNull(cvss3('CVSS:4.0/AV:N/AC:L/AT:N/PR:N/UI:N/VC:H/VI:H/VA:H/SC:N/SI:N/SA:N'))
    assert.isNull(cvss3('garbage'))
  })

  test('advisories: severity from score, words or Ubuntu priority; fixed versions', ({
    assert,
  }) => {
    const a = toAdvisory('x', advisories['DEBIAN-CVE-2024-1'] as never)
    assert.equal(a.severity, 'critical')
    assert.equal(a.score, 9.8)
    assert.equal(a.summary, 'Buffer overflow in openssl.')
    assert.deepEqual(a.fixed['Debian:12\0openssl'], ['3.0.13-1~deb12u1'])
    assert.equal(toAdvisory('x', advisories['GHSA-lodash'] as never).severity, 'high')
    assert.equal(
      toAdvisory('x', { severity: [{ type: 'Ubuntu', score: 'medium' }] } as never).severity,
      'medium'
    )
    assert.equal(toAdvisory('x', {} as never).severity, 'unknown')
  })

  test('inventories from the agent are checked', ({ assert }) => {
    const inv = parseInventory({
      lockfiles: ['a', 3],
      app: [['npm', 'x', '1'], ['npm', 'x'], 'nope', ['npm', 'y', 2]],
      os: 7,
      osPackages: 'no',
    })!
    assert.deepEqual(inv.app, [['npm', 'x', '1']])
    assert.deepEqual(inv.lockfiles, ['a'])
    assert.equal(inv.os, '')
    assert.deepEqual(inv.osPackages, [])
    assert.isNull(parseInventory(null))
  })
})

test.group('Vulnerability checks', (group) => {
  group.each.setup(() => testUtils.db().withGlobalTransaction())
  group.each.teardown(() => {
    useTransport(null)
    settings.clearCache()
  })

  test('a check finds, rates and sorts vulnerabilities and stores them', async ({ assert }) => {
    const sent = fakeOsv({
      'lodash@4.17.20': ['GHSA-lodash', 'OSV-unrated'],
      'openssl@3.0.11-1~deb12u2': ['DEBIAN-CVE-2024-1'],
    })
    const owner = await user('member')
    const { project, build } = await projectWithBuild()
    const op = await run('project.scan', { projectId: project.id }, owner)
    assert.equal(op.status, 'succeeded', op.error ?? '')
    const result = JSON.parse(op.result!)
    assert.deepEqual(result.counts, { critical: 1, high: 1, medium: 0, low: 0, unknown: 1 })
    assert.equal(result.packages, 3)

    // Only package names, versions and ecosystems leave the panel.
    assert.deepEqual(sent, [
      {
        queries: [
          { package: { ecosystem: 'npm', name: 'lodash' }, version: '4.17.20' },
          { package: { ecosystem: 'npm', name: 'left-pad' }, version: '1.3.0' },
          { package: { ecosystem: 'Debian:12', name: 'openssl' }, version: '3.0.11-1~deb12u2' },
        ],
      },
    ])

    await build.refresh()
    const scan = JSON.parse(build.scan!)
    assert.deepEqual(
      scan.findings.map((f: { id: string }) => f.id),
      ['DEBIAN-CVE-2024-1', 'GHSA-lodash', 'OSV-unrated']
    )
    assert.deepEqual(scan.findings[0].fixed, ['3.0.13-1~deb12u1'])
    assert.equal(scan.findings[0].layer, 'os')
    assert.deepEqual(scan.findings[1].aliases, ['CVE-2021-23337'])
    assert.isNotNull(build.scannedAt)
  })

  test('builds without a package list explain what to do', async ({ assert }) => {
    fakeOsv({})
    const owner = await user()
    const { project } = await projectWithBuild(null)
    const op = await run('project.scan', { projectId: project.id }, owner)
    assert.equal(op.status, 'failed')
    assert.include(op.error ?? '', 'build again')
  })

  test('new serious findings on a live build raise an alert, once', async ({ assert }) => {
    fakeOsv({ 'lodash@4.17.20': ['GHSA-lodash'] })
    const owner = await user()
    const { project, build, server } = await projectWithBuild()
    await Deployment.create({
      projectId: project.id,
      buildId: build.id,
      serverId: server.id,
      environment: 'production',
      branch: 'main',
      status: 'active',
      container: 'ra-shop-prod-1',
      port: 20000,
      number: 1,
    })
    // A channel that cannot deliver still records each alert it was given.
    const channel = new AlertChannel()
    channel.merge({ name: 'hook', kind: 'webhook', enabled: true })
    channel.setTarget('http://127.0.0.1:9/hook')
    channel.rotateSecret()
    await channel.save()
    await AlertRule.create({ name: 'Vulns', event: 'security.vulnerable', channelId: channel.id })
    await scanBuild(build)
    await scanBuild(build)
    await settle()
    const events = await AlertEvent.query().where('event', 'security.vulnerable')
    assert.lengthOf(events, 1)
    assert.include(events[0].message ?? '', 'GHSA-lodash')
    void owner
  })

  test('automatic checks are off by default and admin-only to change', async ({ assert }) => {
    const sent = fakeOsv({})
    const { build } = await projectWithBuild(null)
    await recordInventory(build, {
      lockfiles: [],
      app: [['npm', 'a', '1']],
      os: '',
      osPackages: [],
    })
    assert.lengthOf(sent, 0)

    const member = await user('member')
    await assert.rejects(() =>
      engine.request('security.scanning.set', { scanBuilds: true }, actorFromUser(member, 'ui'))
    )
    const owner = await user()
    const op = await run('security.scanning.set', { scanBuilds: true }, owner)
    assert.equal(op.status, 'succeeded')
    assert.isTrue(await settings.get('security.scan_builds', false))
  })
})
