// Upgrade check (ADR 0049), run as root on a throwaway server (a CI runner)
// where an older RootAdmin release is installed and scripts/ci/upgrade-check.sh
// serves the releases named below:
//
//   NEW     the release being built, reached with the old release's rootadmin-update
//   NEXT    the same code with a higher version, reached with the panel's own button
//   BROKEN  a release whose panel cannot start, which has to roll back
//
// Data made in the old release must come through all three, and an agent on
// "another server" must follow the panel by itself.
import { spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'
import { DatabaseSync } from 'node:sqlite'
import assert from 'node:assert/strict'

const { NEW, NEXT, BROKEN } = process.env
const PANEL = 'http://127.0.0.1:3333'
const DB = '/var/lib/rootadmin/panel/db.sqlite3'
const EMAIL = 'owner@example.com'
const PASSWORD = 'a-long-passphrase-for-the-upgrade-check'
const step = (text) => console.log(`\n== ${text}`)

function sh(command, { fails = false } = {}) {
  const r = spawnSync('sh', ['-c', command], { encoding: 'utf8' })
  process.stdout.write(r.stdout + r.stderr)
  assert.equal(r.status !== 0, fails, `${command} exited with ${r.status}`)
  return r.stdout.trim()
}
const installed = () => /^VERSION=(.*)$/m.exec(readFileSync('/etc/rootadmin/release', 'utf8'))[1]

async function waitFor(what, seconds, check) {
  for (let i = 0; i < seconds; i++) {
    const found = await check().catch(() => null)
    if (found) return found
    await sleep(1000)
  }
  throw new Error(`Timed out waiting for ${what}`)
}

/** A browser session, just enough for forms and Inertia pages. */
function browser() {
  const jar = new Map()
  const call = async (method, path, body) => {
    const res = await fetch(PANEL + path, {
      method,
      redirect: 'manual',
      headers: {
        'Accept': 'application/json',
        'Content-Type': 'application/json',
        'Cookie': [...jar].map(([k, v]) => `${k}=${v}`).join('; '),
        'X-XSRF-TOKEN': decodeURIComponent(jar.get('XSRF-TOKEN') ?? ''),
      },
      body: body && JSON.stringify(body),
    })
    for (const c of res.headers.getSetCookie()) {
      const [pair] = c.split(';')
      jar.set(pair.slice(0, pair.indexOf('=')), pair.slice(pair.indexOf('=') + 1))
    }
    return { status: res.status, location: res.headers.get('location'), text: await res.text() }
  }
  return call
}
async function login() {
  const call = browser()
  await call('GET', '/login')
  const res = await call('POST', '/login', { email: EMAIL, password: PASSWORD })
  assert.equal(res.status, 302, 'the owner can sign in')
  assert.ok(!res.location.endsWith('/login'), 'the owner can sign in')
  return call
}

/**
 * Read from a copy, so the running panel is never in the way. The copy keeps
 * the panel's owner, and Ubuntu lets nobody else, not even root, open such a
 * file for writing in /tmp itself. SQLite must write when the copy was taken
 * in the middle of a change, so it goes in a directory of its own.
 */
function read(fn) {
  const dir = mkdtempSync('/tmp/upgrade-check-')
  const copy = `${dir}/db.sqlite3`
  copyFileSync(DB, copy)
  if (existsSync(`${DB}-journal`)) copyFileSync(`${DB}-journal`, `${copy}-journal`)
  const db = new DatabaseSync(copy)
  try {
    return fn(db)
  } finally {
    db.close()
    rmSync(dir, { recursive: true, force: true })
  }
}
const operation = (name) =>
  read((db) =>
    db.prepare('select * from operations where name = ? order by created_at desc').get(name)
  )
async function settled(name, seconds) {
  return waitFor(`${name} to finish`, seconds, async () => {
    const op = operation(name)
    return op && !['queued', 'running'].includes(op.status) ? op : null
  })
}

// Rows people made. What they hold may gain columns, never lose or change values.
const TABLES = ['users', 'projects', 'secrets', 'audit_events', 'servers']
const MOVING = {
  servers: ['last_seen_at', 'metrics', 'facts', 'agent_version', 'updated_at', 'remote_ip', 'kernel'],
}
const snapshot = () =>
  read((db) =>
    Object.fromEntries(TABLES.map((t) => [t, db.prepare(`select * from ${t}`).all()]))
  )
function kept(before, after) {
  for (const t of TABLES) {
    const byId = new Map(after[t].map((r) => [String(r.id), r]))
    for (const row of before[t]) {
      const now = byId.get(String(row.id))
      assert.ok(now, `${t} ${row.id} is still there`)
      for (const [column, value] of Object.entries(row)) {
        if (MOVING[t]?.includes(column)) continue
        assert.deepEqual(now[column], value, `${t}.${column} kept its value`)
      }
    }
    console.log(`${t}: ${before[t].length} row(s) kept`)
  }
}
const agentOf = (name) =>
  read((db) => db.prepare('select * from servers where name = ?').get(name)?.agent_version)

async function healthyAs(version) {
  assert.equal(installed(), version)
  await waitFor('the agent to report its version', 90, async () => agentOf(HOST) === `v${version}`)
  for (const s of ['panel', 'caddy', 'agent']) sh(`systemctl is-active rootadmin-${s}`)
  if (version === OLD) return
  // Caddy's admin API must not be on a port that apps on the server can reach.
  await waitFor("Caddy's admin API to leave its port", 60, async () =>
    fetch('http://127.0.0.1:2019/config/').then(() => false, () => true)
  )
  sh('curl -fsS --unix-socket /run/rootadmin-caddy/admin.sock http://localhost/config/')
}

/* ------------------------------------------------------------------------ */
const OLD = installed()
const HOST = sh('hostname')

step(`Make data in ${OLD}`)
const token = /^SETUP_TOKEN=(.*)$/m.exec(readFileSync('/etc/rootadmin/panel.env', 'utf8'))[1]
const setup = browser()
await setup('GET', `/setup?token=${token}`)
const made = await setup('POST', '/setup', {
  fullName: 'Owner',
  email: EMAIL,
  password: PASSWORD,
  password_confirmation: PASSWORD,
  setupToken: token,
})
assert.equal(made.status, 302, 'setup')
const { id: serverId } = read((db) => db.prepare('select id from servers').get())
for (const [name, input] of [
  ['secret.set', { name: 'UPGRADE_CHECK', value: 'kept-secret' }],
  [
    'project.create',
    { name: 'Kept', repoUrl: 'https://github.com/acme/web.git', branch: 'main', serverId },
  ],
]) {
  await setup('POST', '/operations', { name, input })
  const op = await settled(name, 30)
  assert.equal(op.status, 'succeeded', `${name}: ${op.error}`)
}
let before = snapshot()

step(`${OLD} -> ${NEW} with the updater of ${OLD}`)
sh(`rootadmin-update --version ${NEW}`)
await healthyAs(NEW)
kept(before, snapshot())
let web = await login()
await web('POST', '/operations', { name: 'audit.verify', input: {} })
assert.equal((await settled('audit.verify', 60)).status, 'succeeded', 'the audit trail verifies')

// From here the panel's agent starts the updates: tell it where this check's releases are.
const config = JSON.parse(readFileSync('/etc/rootadmin/agent.json', 'utf8'))
config.updates = {
  download_base: process.env.ROOTADMIN_DOWNLOAD_BASE,
  release_keys: [process.env.CHECK_KEY],
}
writeFileSync('/etc/rootadmin/agent.json', JSON.stringify(config, null, 2))
sh('systemctl restart rootadmin-agent')

step('An agent on another server joins')
sh('sh scripts/ci/remote-agent.sh')
await waitFor('the second agent', 60, async () => agentOf('remote-1') === `v${NEW}`)
before = snapshot()

step(`${NEW} -> ${NEXT} from Settings, Updates`)
await waitFor('the panel to know its own server', 90, async () => {
  const facts = read((db) =>
    db.prepare('select facts from servers where name = ?').get(HOST)
  ).facts
  return JSON.parse(facts).panelHost
})
await web('POST', '/settings/updates', { name: 'panel.update', input: { version: NEXT } })
const update = await settled('panel.update', 300)
assert.equal(update.status, 'succeeded', update.error)
await healthyAs(NEXT)
kept(before, snapshot())

step(`The other server's agent follows to ${NEXT}`)
await waitFor('the second agent to update', 240, async () => agentOf('remote-1') === `v${NEXT}`)
assert.equal((await settled('server.agent.update', 60)).status, 'succeeded')
assert.ok(!existsSync('/opt/ra-remote/rootadmin-agent.previous'), 'the trial is over')

step(`${NEXT} -> ${BROKEN}, which cannot start, goes back`)
web = await login()
before = snapshot() // after signing in, which changes the user's row
await web('POST', '/settings/updates', { name: 'panel.update', input: { version: BROKEN } })
await waitFor('the rollback', 300, async () => {
  const s = readFileSync('/etc/rootadmin/update-status', 'utf8')
  return s.includes(`TO=${BROKEN}`) && s.includes('STATE=failed')
})
await waitFor('the old panel', 120, async () => (await fetch(`${PANEL}/login`)).ok)
const failed = await settled('panel.update', 120)
assert.equal(failed.status, 'failed')
assert.match(failed.error, new RegExp(`went back to ${NEXT}`))
await healthyAs(NEXT)
kept(before, snapshot())
await login()

console.log('\nUpgrades, the agents and the rollback work.')
