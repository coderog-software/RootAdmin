import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import https from 'node:https'
import type net from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { Writable } from 'node:stream'
import { test } from '@japa/runner'
import testUtils from '@adonisjs/core/services/test_utils'
import env from '#start/env'
import User from '#models/user'
import CpanelImport from '#models/cpanel_import'
import engine from '#services/operation_engine'
import { actorFromUser } from '#services/actor'
import { safeDownload } from '#services/safe_http'
import { urlTestOptions } from '#app/operations/cpanel_url'
import '#app/operations/index'

/** M18: a cPanel backup fetched from a link. */

function material() {
  const dir = mkdtempSync(join(tmpdir(), 'urlcert-'))
  execFileSync(
    'openssl',
    [
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-days',
      '1',
      '-subj',
      '/CN=localhost',
      '-addext',
      'subjectAltName=DNS:localhost,IP:127.0.0.1',
      '-keyout',
      join(dir, 'key.pem'),
      '-out',
      join(dir, 'cert.pem'),
    ],
    { stdio: 'ignore' }
  )
  return {
    key: readFileSync(join(dir, 'key.pem'), 'utf8'),
    cert: readFileSync(join(dir, 'cert.pem'), 'utf8'),
  }
}

function makeBackup() {
  const root = mkdtempSync(join(tmpdir(), 'cpanel-'))
  const top = 'backup-12.18.2026_10-00-00_acme'
  const put = (rel: string, body: string) => {
    const p = join(root, top, rel)
    mkdirSync(dirname(p), { recursive: true })
    writeFileSync(p, body)
  }
  put('userdata/main', '---\nmain_domain: acme.example\nuser: acme\n')
  put('userdata/acme.example', 'documentroot: /home/acme/public_html\n')
  put('homedir/public_html/index.php', '<?php echo 1;')
  const file = join(root, 'b.tar.gz')
  execFileSync('tar', ['czf', file, '-C', root, top])
  return readFileSync(file)
}

const sink = () =>
  new Writable({
    write(_c, _e, done) {
      done()
    },
  })

test.group('cPanel backup from a link (M18)', (group) => {
  const tlsFiles = material()
  const backup = makeBackup()
  const server = https.createServer(tlsFiles, (incoming, res) => {
    const req = { url: new URL(incoming.url ?? '/', 'https://x').pathname }
    if (req.url === '/b/backup-acme.tar.gz') {
      res.writeHead(200, { 'Content-Length': backup.length })
      return res.end(backup)
    }
    if (req.url === '/go') {
      res.writeHead(302, { Location: '/b/backup-acme.tar.gz' })
      return res.end()
    }
    if (req.url === '/plain') {
      res.writeHead(302, { Location: 'http://example.com/b.tar.gz' })
      return res.end()
    }
    if (req.url === '/loop') {
      res.writeHead(302, { Location: '/loop' })
      return res.end()
    }
    if (req.url === '/notbackup') {
      res.writeHead(200)
      return res.end('hello')
    }
    res.writeHead(404)
    res.end()
  })
  let base = ''

  group.setup(async () => {
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
    base = `https://localhost:${(server.address() as net.AddressInfo).port}`
    urlTestOptions.ca = tlsFiles.cert
    urlTestOptions.privateOk = true
    return () => {
      server.close()
      delete urlTestOptions.ca
      delete urlTestOptions.privateOk
    }
  })
  group.each.setup(() => testUtils.db().withGlobalTransaction())

  async function fetchUrl(user: User, url: string) {
    const { operation } = await engine.request(
      'cpanel.fetch_url',
      { url },
      actorFromUser(user, 'ui')
    )
    await engine.drain()
    await operation.refresh()
    return operation
  }

  test('downloads through a redirect and reads the backup', async ({ assert }) => {
    const user = await User.create({
      email: 'a@url.example',
      password: 'a-long-passphrase',
      role: 'member',
    })
    const op = await fetchUrl(user, `${base}/go?sig=secret-signature`)
    assert.equal(op.status, 'succeeded', op.error ?? '')
    const result = JSON.parse(op.result!)
    assert.equal(result.size, backup.length)
    assert.equal(result.summary.sites[0].domain, 'acme.example')
    const row = await CpanelImport.findOrFail(result.importId)
    assert.equal(row.createdById, user.id)
    assert.equal(row.fileName, 'backup-acme.tar.gz')
    assert.isTrue(readFileSync(row.archivePath).equals(backup))
    // A signed link is a secret: it is not stored in the clear.
    assert.notInclude(op.input, 'secret-signature')
  })

  test('refuses http, too many redirects, errors and files that are not backups', async ({
    assert,
  }) => {
    const user = await User.create({
      email: 'b@url.example',
      password: 'a-long-passphrase',
      role: 'member',
    })
    const cases: [string, RegExp][] = [
      ['http://example.com/b.tar.gz', /https link/],
      [`${base}/plain`, /Only https links/],
      [`${base}/loop`, /redirects too many times/],
      [`${base}/missing`, /answered 404/],
      [`${base}/notbackup`, /backup|gzip|header/i],
      ['https://user:pw@example.com/b.tar.gz', /https link/],
    ]
    for (const [url, error] of cases) {
      const op = await fetchUrl(user, url)
      assert.equal(op.status, 'failed', url)
      assert.match(op.error ?? '', error, url)
      assert.notInclude(op.error ?? '', 'example.com', 'errors do not repeat the link')
    }
    const rows = await CpanelImport.all()
    assert.lengthOf(rows, 0)
  })

  test('private and loopback addresses are refused', async ({ assert }) => {
    const port = (server.address() as net.AddressInfo).port
    // The test setup allows private addresses for other suites; production does not.
    env.set('MONITOR_ALLOW_PRIVATE', false)
    try {
      for (const url of [`https://127.0.0.1:${port}/go`, `https://localhost:${port}/go`]) {
        await assert.rejects(
          () => safeDownload(url, sink(), { maxBytes: 1e9, ca: tlsFiles.cert }),
          /private address/
        )
      }
    } finally {
      env.set('MONITOR_ALLOW_PRIVATE', true)
    }
  })

  test('the size cap holds', async ({ assert }) => {
    await assert.rejects(
      () =>
        safeDownload(`${base}/b/backup-acme.tar.gz`, sink(), {
          maxBytes: 100,
          ca: tlsFiles.cert,
          privateOk: true,
        }),
      /larger than the import limit/
    )
  })
})
