// What the checks in this folder share to use a panel installed on this
// machine as its owner would. Run as root.
import { spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'
import { DatabaseSync } from 'node:sqlite'
import assert from 'node:assert/strict'

export const PANEL = 'http://127.0.0.1:3333'
const DB = '/var/lib/rootadmin/panel/db.sqlite3'
const EMAIL = 'owner@example.com'
const PASSWORD = 'a-long-passphrase-for-the-upgrade-check'
export const step = (text) => console.log(`\n== ${text}`)

export function sh(command, { fails = false } = {}) {
  const r = spawnSync('sh', ['-c', command], { encoding: 'utf8' })
  process.stdout.write(r.stdout + r.stderr)
  assert.equal(r.status !== 0, fails, `${command} exited with ${r.status}`)
  return r.stdout.trim()
}

export async function waitFor(what, seconds, check) {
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
export async function login() {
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
export function read(fn) {
  const dir = mkdtempSync('/tmp/panel-check-')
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
export const operation = (name) =>
  read((db) =>
    db.prepare('select * from operations where name = ? order by created_at desc').get(name)
  )
export async function settled(name, seconds) {
  return waitFor(`${name} to finish`, seconds, async () => {
    const op = operation(name)
    return op && !['queued', 'running'].includes(op.status) ? op : null
  })
}

/** Make the owner's account with the setup link; returns their session. */
export async function setUpOwner() {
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
  return setup
}
