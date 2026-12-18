import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { test } from '@japa/runner'
import { DateTime } from 'luxon'
import testUtils from '@adonisjs/core/services/test_utils'
import env from '#start/env'
import User from '#models/user'
import Server from '#models/server'
import Project from '#models/project'
import Operation from '#models/operation'
import Addon from '#models/addon'
import AddonLink from '#models/addon_link'
import EnvVar from '#models/env_var'
import engine from '#services/operation_engine'
import { actorFromUser } from '#services/actor'
import { envFor, fillLinks } from '#services/deploys'
import { TEMPLATES } from '#app/catalogue/templates'
import '#app/operations/index'

/** M18 part 1: the template catalogue. */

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
type AgentJob = { id: string; kind: string; args: Record<string, unknown> }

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
    body: JSON.stringify(
      ok ? { ok: true, output: { ready: true } } : { ok: false, error: 'not in this test' }
    ),
  })

async function world() {
  const server = new Server()
  server.merge({ name: 'web-1', enrolledAt: DateTime.now(), lastSeenAt: DateTime.now() })
  await server.save()
  const token = server.issueAgentToken()
  await server.save()
  const member = await User.create({
    email: 'dev@catalogue.example',
    password: 'a-long-passphrase',
    role: 'member',
  })
  return { server, token, member }
}

test.group('Template catalogue (M18)', (group) => {
  group.each.setup(() => testUtils.db().withGlobalTransaction())

  test('every starter in this repository exists', ({ assert }) => {
    const root = join(import.meta.dirname, '..', '..', '..', '..')
    for (const t of TEMPLATES.filter((x) => x.repoUrl === null)) {
      assert.isTrue(existsSync(join(root, t.rootDir)), `${t.id}: ${t.rootDir} is missing`)
    }
    assert.equal(new Set(TEMPLATES.map((t) => t.id)).size, TEMPLATES.length)
  })

  test('deploying a template creates the project, add-on, link and variables, then builds', async ({
    assert,
  }) => {
    const { server, token, member } = await world()
    const actor = actorFromUser(member, 'ui')
    const { operation } = await engine.request(
      'template.deploy',
      { templateId: 'laravel', name: 'Shop', serverId: server.id },
      actor
    )
    const done = engine.drain()
    const addonJob = await nextJob(token)
    assert.equal(addonJob.kind, 'addon.run')
    assert.equal(addonJob.args.kind, 'postgres')
    await reply(token, addonJob.id, true)
    const buildJob = await nextJob(token)
    assert.equal(buildJob.kind, 'build.run')
    assert.equal(buildJob.args.repoUrl, 'https://github.com/laravel/laravel')
    assert.equal(buildJob.args.branch, '13.x')
    await reply(token, buildJob.id, false)
    await done
    await operation.refresh()
    assert.equal(operation.status, 'succeeded', operation.error ?? '')

    const result = JSON.parse(operation.result!)
    const project = await Project.findOrFail(result.projectId)
    assert.equal(project.healthPath, '/up')
    assert.equal(project.createdById, member.id)
    const addon = await Addon.findOrFail(result.addons[0].addonId)
    assert.equal(addon.kind, 'postgres')
    assert.isNotNull(
      await AddonLink.query().where('project_id', project.id).where('addon_id', addon.id).first()
    )
    // The first build ran as the person who asked.
    const build = await Operation.findOrFail(result.buildOperationId)
    assert.equal(build.name, 'project.build')
    assert.equal(build.actorId, member.id)

    // Variables in both environments; the key is fresh and secret; DB_URL follows the add-on.
    const vars = await EnvVar.query().where('project_id', project.id)
    assert.lengthOf(vars, TEMPLATES.find((t) => t.id === 'laravel')!.env.length * 2)
    const key = vars.find((v) => v.key === 'APP_KEY' && v.environment === 'production')!
    assert.match(key.revealValue(), /^base64:[A-Za-z0-9+/]{43}=$/)
    assert.notInclude(JSON.stringify(key.$attributes), key.revealValue())
    const envs = await envFor(project, 'production', 8080)
    assert.equal(envs.DB_URL, envs.DATABASE_URL)
    assert.match(envs.DB_URL, /^postgres:\/\/app:/)
  })

  test('starters from this repository use its templates folder', async ({ assert }) => {
    const { server, token, member } = await world()
    const { operation } = await engine.request(
      'template.deploy',
      { templateId: 'nextjs', name: 'Site', serverId: server.id },
      actorFromUser(member, 'ui')
    )
    const done = engine.drain()
    const buildJob = await nextJob(token)
    assert.equal(buildJob.args.repoUrl, 'https://github.com/coderog-software/RootAdmin')
    assert.equal(buildJob.args.rootDir, 'templates/nextjs')
    await reply(token, buildJob.id, false)
    await done
    await operation.refresh()
    assert.equal(operation.status, 'succeeded', operation.error ?? '')
    assert.equal(
      await Addon.query()
        .count('* as n')
        .first()
        .then((r) => Number(r!.$extras.n)),
      0
    )
  })

  test('what is refused', async ({ assert }) => {
    const { server, member } = await world()
    const viewer = await User.create({
      email: 'look@catalogue.example',
      password: 'a-long-passphrase',
      role: 'viewer',
    })
    await assert.rejects(
      () =>
        engine.request(
          'template.deploy',
          { templateId: 'node', name: 'X1', serverId: server.id },
          actorFromUser(viewer, 'ui')
        ),
      /role/i
    )
    await assert.rejects(
      () =>
        engine.request(
          'template.deploy',
          { templateId: 'no-such', name: 'X2', serverId: server.id },
          actorFromUser(member, 'ui')
        ),
      /templateId|validation/i
    )
    // A token without databases:write cannot create the add-on through a template.
    const tokenActor = { ...actorFromUser(member, 'api'), scopes: ['projects:write'] }
    await assert.rejects(
      () =>
        engine.request(
          'template.deploy',
          { templateId: 'node-postgres', name: 'X3', serverId: server.id },
          tokenActor
        ),
      /databases:write/
    )
    // Unknown link references fail the deploy instead of starting with an empty value.
    assert.throws(() => fillLinks('${link:NOPE}', {}), /No linked add-on provides NOPE/)
    assert.equal(fillLinks('x=${link:A}', { A: '1' }), 'x=1')
  })

  test('anyone on the staff can list templates', async ({ assert }) => {
    const list = await engine.request(
      'catalogue.list',
      {},
      actorFromUser(
        await User.create({
          email: 'v@catalogue.example',
          password: 'a-long-passphrase',
          role: 'viewer',
        }),
        'ui'
      )
    )
    await engine.drain()
    await list.operation.refresh()
    const body = JSON.parse(list.operation.result!)
    assert.includeMembers(
      body.templates.map((t: { id: string }) => t.id),
      ['static', 'node', 'nextjs', 'laravel']
    )
  })
})
