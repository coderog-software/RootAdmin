import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import net from 'node:net'
import tls from 'node:tls'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from '@japa/runner'
import { DateTime } from 'luxon'
import testUtils from '@adonisjs/core/services/test_utils'
import env from '#start/env'
import User from '#models/user'
import Server from '#models/server'
import CpanelImport from '#models/cpanel_import'
import engine from '#services/operation_engine'
import { actorFromUser } from '#services/actor'
import { useCpanelTransport } from '#services/cpanel_api'
import { fetchTiming, ftpTestOptions } from '#app/operations/cpanel_fetch'
import '#app/operations/index'

/** M18, cPanel import option B: fetch the backup with an API token. */

const PASSWORD = 'a-long-passphrase'
const TOKEN = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ012345'
const BACKUP = 'backup-12.18.2026_10-00-00_acme.tar.gz'
const base = () => `http://${env.get('HOST')}:${env.get('PORT')}`

function tlsMaterial() {
  const dir = mkdtempSync(join(tmpdir(), 'ftpcert-'))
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
      '/CN=cpanel.test',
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
  put('mysql/acme_db.sql', 'CREATE TABLE t (id int);\n')
  const file = join(root, 'b.tar.gz')
  execFileSync('tar', ['czf', file, '-C', root, top])
  return readFileSync(file)
}

/** A small explicit-FTPS server: TLS required on both connections, one file. */
function fakeFtps(material: { key: string; cert: string }, file: Buffer, password: () => string) {
  const seen: string[] = []
  const server = net.createServer((plain) => {
    let sock: net.Socket = plain
    let buf = ''
    let dataServer: net.Server | null = null
    let dataSock: Promise<tls.TLSSocket> | null = null
    const say = (l: string) => sock.write(`${l}\r\n`)
    const onData = (chunk: Buffer) => {
      buf += chunk.toString('utf8')
      let i
      while ((i = buf.indexOf('\r\n')) >= 0) {
        const line = buf.slice(0, i)
        buf = buf.slice(i + 2)
        handle(line)
      }
    }
    const handle = (line: string) => {
      const [cmd, ...rest] = line.split(' ')
      const arg = rest.join(' ')
      seen.push(cmd === 'PASS' ? 'PASS ***' : line)
      const secure = sock !== plain
      if (cmd === 'AUTH') {
        say('234 AUTH TLS OK')
        plain.removeListener('data', onData)
        const t = new tls.TLSSocket(plain, {
          isServer: true,
          key: material.key,
          cert: material.cert,
        })
        t.on('data', onData)
        t.on('error', () => {})
        sock = t
        return
      }
      if (!secure) return say('530 TLS required')
      if (cmd === 'PBSZ' || cmd === 'PROT' || cmd === 'TYPE') return say('200 OK')
      if (cmd === 'USER') return say('331 Password please')
      if (cmd === 'PASS') return arg === password() ? say('230 In') : say('530 Login incorrect')
      if (cmd === 'SIZE') return arg === BACKUP ? say(`213 ${file.length}`) : say('550 No')
      if (cmd === 'EPSV') {
        dataServer = net.createServer()
        dataSock = new Promise((resolve) =>
          dataServer!.once('connection', (raw) =>
            resolve(
              new tls.TLSSocket(raw, { isServer: true, key: material.key, cert: material.cert })
            )
          )
        )
        dataServer.listen(0, '127.0.0.1', () =>
          say(
            `229 Entering Extended Passive Mode (|||${(dataServer!.address() as net.AddressInfo).port}|)`
          )
        )
        return
      }
      if (cmd === 'RETR' && dataSock) {
        say('150 Opening')
        void dataSock.then((d) => {
          d.on('error', () => {})
          d.end(file, () => {
            say('226 Done')
            dataServer?.close()
          })
        })
        return
      }
      if (cmd === 'QUIT') return say('221 Bye')
      say('502 No')
    }
    plain.on('data', onData)
    plain.on('error', () => {})
    say('220 Fake FTPS')
  })
  return { server, seen }
}

type Call = { path: string; params: URLSearchParams; auth: string }

/** Answers cPanel API calls the way a cPanel account would. */
function fakeCpanel(opts: { failAuth?: boolean } = {}) {
  const calls: Call[] = []
  let listed = 0
  const state = { ftpPassword: '' }
  useCpanelTransport(async (url, headers) => {
    const u = new URL(url)
    const call = { path: u.pathname, params: u.searchParams, auth: headers.Authorization }
    calls.push(call)
    if (opts.failAuth) return { status: 401, body: '' }
    const ok = (data: unknown) => ({ status: 200, body: JSON.stringify({ status: 1, data }) })
    switch (u.pathname) {
      case '/execute/DomainInfo/list_domains':
        return ok({ main_domain: 'acme.example' })
      case '/execute/Backup/fullbackup_to_homedir':
        return ok({ pid: '2857' })
      case '/execute/Ftp/add_ftp':
        state.ftpPassword = u.searchParams.get('pass') ?? ''
        return ok(null)
      case '/execute/Ftp/delete_ftp':
        return ok(null)
      case '/json-api/cpanel': {
        const func = u.searchParams.get('cpanel_jsonapi_func')
        let data: unknown[] = [{ src: 'x', dest: 'y', result: 1 }]
        if (func === 'listfullbackups') {
          listed++
          data = [{ file: 'backup-1.1.2026_00-00-00_acme.tar.gz', status: 'complete', time: 1 }]
          if (listed === 2) data.push({ file: BACKUP, status: 'inprogress', time: 0 })
          if (listed > 2) data.push({ file: BACKUP, status: 'complete', time: 2 })
        }
        return {
          status: 200,
          body: JSON.stringify({ cpanelresult: { data, event: { result: 1 } } }),
        }
      }
    }
    return { status: 404, body: '' }
  })
  return { calls, state }
}

function browser() {
  const jar = new Map<string, string>()
  return async (path: string, init: RequestInit = {}) => {
    const res = await fetch(`${base()}${path}`, {
      ...init,
      redirect: 'manual',
      headers: {
        'Accept': 'application/json',
        'Content-Type': 'application/json',
        ...(init.headers as Record<string, string>),
        'Cookie': [...jar].map(([k, v]) => `${k}=${v}`).join('; '),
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

test.group('cPanel fetch with an API token (M18)', (group) => {
  const material = tlsMaterial()
  const file = makeBackup()
  let passwordFor = () => ''
  const ftp = fakeFtps(material, file, () => passwordFor())

  group.setup(async () => {
    await new Promise<void>((r) => ftp.server.listen(0, '127.0.0.1', () => r()))
    ftpTestOptions.ca = material.cert
    ftpTestOptions.privateOk = true
    ftpTestOptions.address = '127.0.0.1'
    ftpTestOptions.port = (ftp.server.address() as net.AddressInfo).port
    fetchTiming.pollMs = 10
    return () => {
      ftp.server.close()
      useCpanelTransport(null)
      delete ftpTestOptions.ca
      delete ftpTestOptions.privateOk
      delete ftpTestOptions.address
      delete ftpTestOptions.port
      fetchTiming.pollMs = 15_000
    }
  })
  group.each.setup(() => {
    ftp.seen.length = 0
    return testUtils.db().withGlobalTransaction()
  })

  test('cPanel makes a backup, it comes over FTPS, and nothing is left on cPanel', async ({
    assert,
  }) => {
    const member = await User.create({
      email: 'dev@fetch.example',
      password: PASSWORD,
      role: 'member',
    })
    await User.create({ email: 'other@fetch.example', password: PASSWORD, role: 'member' })
    const cp = fakeCpanel()
    const go = await signIn(member.email)
    const res = await go('/imports/cpanel/fetch', {
      method: 'POST',
      body: JSON.stringify({ host: 'cpanel.test', port: '2083', user: 'acme', token: TOKEN }),
    })
    assert.equal(res.status, 200, await res.clone().text())
    const { operationId } = (await res.json()) as { operationId: string }

    // The FTP password is whatever the panel chose when it made the account.
    passwordFor = () => cp.state.ftpPassword
    await engine.drain()

    const status = await go(`/imports/cpanel/fetch/${operationId}`)
    const body = (await status.json()) as any
    assert.equal(body.status, 'done', JSON.stringify(body))
    assert.equal(body.upload.fileName, BACKUP)
    assert.equal(body.upload.size, file.length)
    assert.equal(body.upload.summary.sites[0].domain, 'acme.example')
    const row = await CpanelImport.findOrFail(body.upload.importId)
    assert.equal(row.createdById, member.id)
    assert.equal(row.sha256, createHash('sha256').update(file).digest('hex'))
    assert.isTrue(readFileSync(row.archivePath).equals(file))

    // Every call carried the token in cPanel's own header, to the account's host.
    for (const c of cp.calls) assert.equal(c.auth, `cpanel acme:${TOKEN}`)
    const add = cp.calls.find((c) => c.path === '/execute/Ftp/add_ftp')!
    const ftpUser = add.params.get('user')!
    assert.match(ftpUser, /^raimport[0-9a-f]{8}$/)
    assert.match(add.params.get('homedir')!, /^rootadmin-import-[0-9a-f]{8}$/)
    assert.isAtLeast(cp.state.ftpPassword.length, 24)
    const move = cp.calls.find((c) => c.params.get('op') === 'move')!
    assert.equal(move.params.get('sourcefiles'), BACKUP)
    assert.equal(move.params.get('destfiles'), add.params.get('homedir'))
    const del = cp.calls.find((c) => c.path === '/execute/Ftp/delete_ftp')!
    assert.equal(del.params.get('user'), ftpUser)
    assert.equal(del.params.get('destroy'), '1')
    assert.isUndefined(cp.calls.find((c) => c.params.get('op') === 'unlink'))
    // TLS before the login, encrypted data, the temporary account.
    assert.deepEqual(ftp.seen.slice(0, 4), [
      'AUTH TLS',
      'PBSZ 0',
      'PROT P',
      `USER ${ftpUser}@acme.example`,
    ])

    // Only the person who started it can see the result.
    const other = await signIn('other@fetch.example')
    const peek = await other(`/imports/cpanel/fetch/${operationId}`)
    assert.equal(peek.status, 404)

    // The token is not in the stored input in the clear.
    const { default: Operation } = await import('#models/operation')
    const op = await Operation.findOrFail(operationId)
    assert.notInclude(op.input, TOKEN)
  }).timeout(30_000)

  test('a failed download still removes the FTP account and keeps no file', async ({ assert }) => {
    const member = await User.create({
      email: 'dev2@fetch.example',
      password: PASSWORD,
      role: 'member',
    })
    const cp = fakeCpanel()
    passwordFor = () => 'not-the-one-the-panel-chose'
    const { operation } = await engine.request(
      'cpanel.fetch',
      { host: 'cpanel.test', user: 'acme', token: TOKEN },
      actorFromUser(member, 'ui')
    )
    await engine.drain()
    await operation.refresh()
    assert.equal(operation.status, 'failed')
    assert.match(operation.error ?? '', /FTP PASS failed: 530/)
    assert.isDefined(cp.calls.find((c) => c.path === '/execute/Ftp/delete_ftp'))
    const rows = await CpanelImport.all()
    assert.lengthOf(rows, 0)
  }).timeout(30_000)

  test('a refused token and a bad host fail early', async ({ assert }) => {
    const member = await User.create({
      email: 'dev3@fetch.example',
      password: PASSWORD,
      role: 'member',
    })
    const cp = fakeCpanel({ failAuth: true })
    const { operation } = await engine.request(
      'cpanel.fetch',
      { host: 'cpanel.test', user: 'acme', token: TOKEN },
      actorFromUser(member, 'ui')
    )
    await engine.drain()
    await operation.refresh()
    assert.equal(operation.status, 'failed')
    assert.match(operation.error ?? '', /refused the token/)
    assert.isUndefined(cp.calls.find((c) => c.path.includes('Backup')))

    const { operation: bad } = await engine.request(
      'cpanel.fetch',
      { host: '127.0.0.1', user: 'acme', token: TOKEN },
      actorFromUser(member, 'ui')
    )
    await engine.drain()
    await bad.refresh()
    assert.equal(bad.status, 'failed')
    assert.match(bad.error ?? '', /host name/)
  })

  test('an upload can only be imported by the person who made it (or an admin)', async ({
    assert,
  }) => {
    const owner = await User.create({
      email: 'up@fetch.example',
      password: PASSWORD,
      role: 'member',
    })
    const other = await User.create({
      email: 'no@fetch.example',
      password: PASSWORD,
      role: 'member',
    })
    const server = new Server()
    server.merge({ name: 'web-9', enrolledAt: DateTime.now(), lastSeenAt: DateTime.now() })
    await server.save()
    const row = new CpanelImport()
    row.id = crypto.randomUUID()
    row.merge({
      fileName: BACKUP,
      size: file.length,
      sha256: 'x'.repeat(64),
      status: 'uploaded',
      summary: JSON.stringify({
        user: 'acme',
        mainDomain: 'acme.example',
        sites: [
          {
            domain: 'acme.example',
            docRoot: 'public_html',
            aliases: [],
            wordpress: false,
            dbName: null,
          },
        ],
        databases: [],
      }),
      createdById: owner.id,
      expiresAt: DateTime.now().plus({ hours: 1 }),
    })
    await row.save()
    const { operation } = await engine.request(
      'cpanel.import',
      { importId: row.id, serverId: server.id, sites: [{ docRoot: 'public_html', name: 'Acme' }] },
      actorFromUser(other, 'ui')
    )
    await engine.drain()
    await operation.refresh()
    assert.equal(operation.status, 'failed')
    assert.match(operation.error ?? '', /belongs to someone else/)
    await row.refresh()
    assert.equal(row.status, 'uploaded')
    assert.isFalse(existsSync(row.archivePath))
  })
})
