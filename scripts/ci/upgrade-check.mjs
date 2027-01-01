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
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import assert from 'node:assert/strict'
import { PANEL, login, read, settled, setUpOwner, sh, step, waitFor } from './panel.mjs'

const { NEW, NEXT, BROKEN } = process.env
const installed = () => /^VERSION=(.*)$/m.exec(readFileSync('/etc/rootadmin/release', 'utf8'))[1]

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
const setup = await setUpOwner()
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
