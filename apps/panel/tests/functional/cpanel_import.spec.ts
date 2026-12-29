import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { gzipSync } from 'node:zlib'
import { test } from '@japa/runner'
import { DateTime } from 'luxon'
import testUtils from '@adonisjs/core/services/test_utils'
import env from '#start/env'
import User from '#models/user'
import Server from '#models/server'
import Project from '#models/project'
import EnvVar from '#models/env_var'
import CpanelImport from '#models/cpanel_import'
import engine from '#services/operation_engine'
import { actorFromUser } from '#services/actor'
import { summarize } from '#services/cpanel_backup'
import '#app/operations/index'

/** M18: sites from a cPanel full backup. */

const PASSWORD = 'a-long-passphrase'
const base = () => `http://${env.get('HOST')}:${env.get('PORT')}`

/** A cPanel-shaped backup built with the system tar. */
function makeBackup() {
  const root = mkdtempSync(join(tmpdir(), 'cpanel-'))
  const top = 'backup-12.18.2026_10-00-00_acme'
  const put = (rel: string, body: string) => {
    const p = join(root, top, rel)
    mkdirSync(dirname(p), { recursive: true })
    writeFileSync(p, body)
  }
  put(
    'userdata/main',
    [
      '---',
      'addon_domains:',
      '  shop.com: shop.acme.example',
      'main_domain: acme.example',
      'parked_domains:',
      '  - acme-alias.example',
      'sub_domains:',
      '  - shop.acme.example',
      '  - blog.acme.example',
      'user: acme',
      '',
    ].join('\n')
  )
  put(
    'userdata/acme.example',
    'documentroot: /home/acme/public_html\nserveralias: www.acme.example mail.acme.example\nservername: acme.example\n'
  )
  put(
    'userdata/shop.acme.example',
    'documentroot: /home/acme/shop.com\nservername: shop.acme.example\n'
  )
  put('userdata/blog.acme.example', 'documentroot: /home/acme/public_html/blog\n')
  put('homedir/public_html/index.php', '<?php require "wp-blog-header.php";')
  put(
    'homedir/public_html/wp-config.php',
    "<?php\ndefine( 'DB_NAME', 'acme_wp' );\ndefine( 'DB_USER', 'acme_u' );\n"
  )
  put('homedir/public_html/blog/index.html', '<h1>blog</h1>')
  put('homedir/shop.com/index.php', '<?php echo "shop";')
  put('homedir/.ssh/id_rsa', 'KEY')
  put('mysql/acme_wp.sql', 'CREATE TABLE wp_posts (id int);\n')
  put('mysql/acme_shop.sql', 'CREATE TABLE t (id int);\n')
  put('mysql.sql', 'GRANT USAGE ON *.* TO acme;\n')
  const file = join(root, 'backup.tar.gz')
  execFileSync('tar', ['czf', file, '-C', root, top])
  return file
}

function browser() {
  const jar = new Map<string, string>()
  return async (path: string, init: RequestInit = {}) => {
    const res = await fetch(`${base()}${path}`, {
      ...init,
      redirect: 'manual',
      headers: {
        Accept: 'application/json',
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

async function signIn(email: string) {
  const go = browser()
  await go('/login', { headers: { Accept: 'text/html' } })
  const res = await go('/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Accept': 'text/html' },
    body: JSON.stringify({ email, password: PASSWORD }),
  })
  if (res.status !== 302) throw new Error(`login ${res.status}`)
  return go
}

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
async function nextJob(token: string) {
  for (let i = 0; i < 40; i++) {
    const res = await agentApi('/jobs', token)
    const body = (await res.json()) as { jobs?: AgentJob[] }
    if (body.jobs?.length) return body.jobs[0]
  }
  throw new Error('no job arrived')
}
const reply = (token: string, id: string, ok: boolean) =>
  agentApi(`/jobs/${id}`, token, {
    method: 'POST',
    body: JSON.stringify(ok ? { ok: true, output: { ready: true } } : { ok: false, error: 'no' }),
  })

async function world() {
  const server = new Server()
  server.merge({ name: 'web-1', enrolledAt: DateTime.now(), lastSeenAt: DateTime.now() })
  await server.save()
  const token = server.issueAgentToken()
  await server.save()
  const member = await User.create({
    email: 'dev@cpanel.example',
    password: PASSWORD,
    role: 'member',
  })
  return { server, token, member }
}

test.group('cPanel import (M18)', (group) => {
  group.each.setup(() => testUtils.db().withGlobalTransaction())

  test('reads sites, document roots and databases from a backup', async ({ assert }) => {
    const summary = await summarize(makeBackup())
    assert.equal(summary.user, 'acme')
    assert.equal(summary.mainDomain, 'acme.example')
    assert.deepEqual(
      summary.sites.map((s) => [s.domain, s.docRoot, s.wordpress, s.dbName]),
      [
        ['acme.example', 'public_html', true, 'acme_wp'],
        ['shop.com', 'shop.com', false, null],
        ['blog.acme.example', 'public_html/blog', false, null],
      ]
    )
    assert.deepEqual(summary.sites[0].aliases, [
      'www.acme.example',
      'mail.acme.example',
      'acme-alias.example',
    ])
    assert.deepEqual(
      summary.databases.map((d) => d.dump),
      ['acme_shop.sql', 'acme_wp.sql']
    )
  })

  test('a file that is not a cPanel backup is refused', async ({ assert }) => {
    const file = join(mkdtempSync(join(tmpdir(), 'cpanel-')), 'x.tar.gz')
    writeFileSync(file, gzipSync(Buffer.alloc(1024)))
    await assert.rejects(() => summarize(file), /not a cPanel full backup/)
    writeFileSync(file, 'plain text')
    await assert.rejects(() => summarize(file))
  })

  test('a damaged file name record is refused, not read forever', async ({ assert }) => {
    const header = Buffer.alloc(512)
    header.write('x', 0)
    header.write('00000000012', 124)
    header.write('x', 156)
    const body = Buffer.alloc(512)
    body.write('0 note=abc')
    const file = join(mkdtempSync(join(tmpdir(), 'cpanel-')), 'x.tar.gz')
    writeFileSync(file, gzipSync(Buffer.concat([header, body, Buffer.alloc(1024)])))
    await assert.rejects(() => summarize(file), /damaged/)
  })

  test('upload, import a WordPress site, and let only that agent download it', async ({
    assert,
  }) => {
    const { server, token, member } = await world()
    const go = await signIn(member.email)
    const raw = readFileSync(makeBackup())
    const res = await go('/imports/cpanel', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/octet-stream',
        'X-File-Name': 'acme%20backup.tar.gz',
      },
      body: raw,
    })
    assert.equal(res.status, 200, await res.clone().text())
    const up = (await res.json()) as { importId: string; fileName: string; size: number }
    assert.equal(up.fileName, 'acme backup.tar.gz')
    assert.equal(up.size, raw.length)
    const row = await CpanelImport.findOrFail(up.importId)
    assert.equal(row.sha256, createHash('sha256').update(raw).digest('hex'))
    assert.isTrue(existsSync(row.archivePath))

    // Nobody can download it before an import starts.
    const early = await agentApi(`/imports/${up.importId}/archive`, token)
    assert.equal(early.status, 404)

    const { operation } = await engine.request(
      'cpanel.import',
      {
        importId: up.importId,
        serverId: server.id,
        domains: true,
        sites: [
          { docRoot: 'public_html', name: 'Acme', domain: 'acme.example', database: 'acme_wp.sql' },
        ],
      },
      actorFromUser(member, 'ui')
    )
    const done = engine.drain()
    const addonJob = await nextJob(token)
    assert.equal(addonJob.kind, 'addon.run')
    assert.equal(addonJob.args.kind, 'mariadb')
    await reply(token, addonJob.id, true)

    const site = await nextJob(token)
    assert.equal(site.kind, 'cpanel.site')
    assert.equal(site.args.docRoot, 'public_html')
    assert.equal(site.args.sha256, row.sha256)
    assert.isTrue(site.args.wordpress)
    assert.equal(site.args.database.dump, 'acme_wp.sql')
    assert.match(site.args.volume, /^ra-vol-acme[a-z0-9-]*-data$/)
    // Now this server's agent can fetch the archive, byte for byte.
    const dl = await agentApi(`/imports/${up.importId}/archive`, token)
    assert.equal(dl.status, 200)
    assert.isTrue(Buffer.from(await dl.arrayBuffer()).equals(raw))
    await reply(token, site.id, true)

    const run = await nextJob(token)
    assert.equal(run.kind, 'container.run')
    assert.equal(run.args.app, 'php-apache')
    assert.equal(run.args.volumes[0].path, '/var/www/html')
    assert.equal(run.args.volumes[0].name, site.args.volume)
    assert.match(run.args.env.WORDPRESS_DB_HOST, /^ra-addon-[a-z0-9-]+:3306$/)
    assert.equal(run.args.env.DB_PORT, '3306')
    await reply(token, run.id, true)
    const edge = await nextJob(token)
    assert.equal(edge.kind, 'edge.apply')
    assert.equal(edge.args.routes[0].host, 'acme.example')
    await reply(token, edge.id, true)
    await done
    await operation.refresh()
    assert.equal(operation.status, 'succeeded', operation.error ?? '')
    const result = JSON.parse(operation.result!)
    assert.equal(result.imported, 1)
    const project = await Project.findOrFail(result.sites[0].projectId)
    assert.equal(project.app, 'php-apache')
    assert.equal(project.productionDomain, 'acme.example')
    const vars = await EnvVar.query().where('project_id', project.id)
    const keys = vars.map((v) => v.key)
    assert.includeMembers(keys, ['WORDPRESS_DB_PASSWORD', 'DB_PASSWORD'])

    // Done: the archive is deleted and can't be imported or fetched again.
    await row.refresh()
    assert.equal(row.status, 'done')
    assert.isFalse(existsSync(row.archivePath))
    const late = await agentApi(`/imports/${up.importId}/archive`, token)
    assert.equal(late.status, 404)
  })

  test('uploads are refused for viewers and for files that are not backups', async ({ assert }) => {
    await world()
    await User.create({ email: 'look@cpanel.example', password: PASSWORD, role: 'viewer' })
    const viewer = await signIn('look@cpanel.example')
    const denied = await viewer('/imports/cpanel', {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: gzipSync(Buffer.alloc(1024)),
    })
    assert.equal(denied.status, 403)

    const member = await signIn('dev@cpanel.example')
    const bad = await member('/imports/cpanel', {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: gzipSync(Buffer.alloc(1024)),
    })
    assert.equal(bad.status, 400)
    assert.match(((await bad.json()) as { error: string }).error, /not a cPanel full backup/)
    const rows = await CpanelImport.all()
    assert.lengthOf(rows, 0)
  })
})
