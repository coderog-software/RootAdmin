// The panel's side of scripts/ci/mesh-check.sh, run as root on the server with
// the panel. What it is asked to do is its first argument.
import assert from 'node:assert/strict'
import { login, read, setUpOwner, sh, step, waitFor } from './panel.mjs'

const [what, ...args] = process.argv.slice(2)
const row = (sql, ...values) => read((db) => db.prepare(sql).get(...values))
const serverId = (name) => row('select id from servers where name = ?', name).id
const online = (name) =>
  waitFor(`the agent of ${name}`, 90, async () => {
    const s = row('select * from servers where name = ?', name)
    return Date.now() - new Date(s.last_seen_at).getTime() < 60_000
  })

/** Request an operation, wait for it and return its result. */
async function run(web, name, input, { fails = false, seconds = 300 } = {}) {
  const res = await web('POST', '/operations', { name, input })
  const id = /operations\/([0-9a-f-]{36})/.exec(res.location ?? '')?.[1]
  assert.ok(id, `${name} was not accepted: ${res.status} ${res.location} ${res.text.slice(0, 500)}`)
  const op = await waitFor(`${name} to finish`, seconds, async () => {
    const o = row('select * from operations where id = ?', id)
    return ['queued', 'running'].includes(o.status) ? null : o
  })
  console.log(`${name}: ${op.status} ${op.error ?? op.result ?? ''}`)
  assert.equal(op.status, fails ? 'failed' : 'succeeded', `${name}: ${op.error}`)
  return fails ? op.error : JSON.parse(op.result)
}
/** Every server has heard from the other one. */
async function connected(web) {
  for (let i = 0; ; i++) {
    const { servers } = await run(web, 'fleet.mesh.status', {})
    if (
      servers.length === 2 &&
      servers.every((s) => s.peers?.length === 1 && s.peers[0].lastHandshakeSeconds < 180)
    )
      return
    assert.ok(i < 12, 'the servers do not reach each other')
    await new Promise((r) => setTimeout(r, 5000))
  }
}
async function build(web, projectId) {
  await run(web, 'project.build', { projectId })
  return row('select * from builds where project_id = ? order by number desc', projectId)
}

if (what === 'set-up') {
  const [oneEndpoint] = args
  const web = await setUpOwner()
  await online('one')
  await online('two')
  const [one, two] = [serverId('one'), serverId('two')]

  step('Two servers join the mesh')
  const error = await run(web, 'fleet.mesh.join', { serverId: one }, { fails: true })
  assert.match(error, /Give the endpoint/)
  await run(web, 'fleet.mesh.join', { serverId: one, endpoint: oneEndpoint })
  await run(web, 'fleet.mesh.join', { serverId: two })
  await connected(web)

  step('The private registry')
  const registry = await run(web, 'fleet.registry.setup', { serverId: one })
  assert.deepEqual(registry.failed, [])

  step('A project on both servers')
  const { projectId } = await run(web, 'project.create', {
    name: 'Web',
    repoUrl: 'https://git.internal:8443/cgi-bin/git/web.git',
    branch: 'main',
    serverId: one,
  })
  // This server can build it without Docker, and does while it is the only one.
  const alone = await build(web, projectId)
  await run(web, 'project.configure', { projectId, productionDomain: 'web.internal' })
  await run(web, 'project.servers.set', { projectId, serverIds: [two] })
  await run(web, 'project.scale', { projectId, replicas: 2 })
  const early = { projectId, buildId: alone.id, environment: 'production' }
  assert.match(await run(web, 'project.deploy', early, { fails: true }), /build the project again/)
  const { id: buildId } = await build(web, projectId)
  await run(web, 'project.deploy', { projectId, buildId, environment: 'production' })
} else if (what === 'after-restart') {
  const web = await login()
  await online('one')
  await online('two')
  await connected(web)
  step('Deploying again still reaches both servers')
  const { id: projectId } = row('select id from projects')
  const { id: buildId } = await build(web, projectId)
  await run(web, 'project.deploy', { projectId, buildId, environment: 'production' })
  sh('docker ps')
} else {
  throw new Error(`Unknown step ${what}`)
}
