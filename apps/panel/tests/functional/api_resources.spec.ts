import { test } from '@japa/runner'
import testUtils from '@adonisjs/core/services/test_utils'
import env from '#start/env'
import User from '#models/user'
import Server from '#models/server'
import Project from '#models/project'
import EnvVar from '#models/env_var'
import Addon from '#models/addon'
import AddonLink from '#models/addon_link'
import Domain from '#models/domain'
import Customer from '#models/customer'
import Package from '#models/package'

const base = () => `http://${env.get('HOST')}:${env.get('PORT')}`
const get = (path: string, token: string) =>
  fetch(`${base()}/api/v1${path}`, {
    headers: { Accept: 'application/json', Authorization: `Bearer ${token}` },
  })

async function statusOf(path: string, token: string) {
  const res = await get(path, token)
  return res.status
}
async function jsonOf<T>(path: string, token: string) {
  const res = await get(path, token)
  return (await res.json()) as T
}

async function issue(user: User, scopes: string[]) {
  const token = await User.accessTokens.create(user, scopes)
  return token.value!.release()
}

async function fixtures() {
  const server = await Server.create({ name: 'web-1' })
  const project = new Project()
  project.merge({
    name: 'Shop',
    slug: 'shop',
    repoUrl: 'https://github.com/acme/shop.git',
    branch: 'main',
    rootDir: '',
    serverId: server.id,
  })
  project.rotateWebhookSecret()
  project.setGitToken('ghp_secret-token')
  await project.save()
  const v = new EnvVar()
  v.merge({ projectId: project.id, environment: 'production', key: 'API_KEY' })
  v.setValue('super-secret-value')
  await v.save()
  const addon = await Addon.create({
    name: 'Main DB',
    slug: 'main-db',
    kind: 'postgres',
    version: '18',
    serverId: server.id,
    container: 'ra-addon-main-db',
    port: 5432,
    status: 'running',
    secrets: 'encrypted-blob',
  })
  await AddonLink.create({ addonId: addon.id, projectId: project.id, prefix: '' })
  await Domain.create({
    hostname: 'app.example.com',
    serverId: server.id,
    upstream: '127.0.0.1:8080',
    status: 'active',
  })
  return { server, project, addon }
}

test.group('API read views for tools', (group) => {
  group.each.setup(() => testUtils.db().withGlobalTransaction())

  test('projects show settings, env names and links but never secrets', async ({ assert }) => {
    const { project, addon } = await fixtures()
    const user = await User.create({
      email: 'm@example.com',
      password: 'a-long-passphrase',
      role: 'member',
    })
    const token = await issue(user, ['projects:read'])

    const one = await get(`/projects/${project.id}`, token)
    assert.equal(one.status, 200)
    const raw = await one.text()
    assert.notInclude(raw, 'super-secret-value')
    assert.notInclude(raw, 'ghp_secret-token')
    assert.notInclude(raw, 'encrypted-blob')
    const body = JSON.parse(raw) as {
      data: {
        slug: string
        autoDeploy: unknown
        hasGitToken: boolean
        env: { key: string; environment: string; version: string }[]
        addons: { addonId: string }[]
      }
    }
    assert.equal(body.data.slug, 'shop')
    assert.isTrue(body.data.hasGitToken)
    // SQLite keeps booleans as 0/1; typed clients need real booleans.
    assert.isBoolean(body.data.autoDeploy)
    assert.equal(body.data.env[0].key, 'API_KEY')
    assert.isString(body.data.env[0].version)
    assert.equal(body.data.addons[0].addonId, addon.id)

    const list = await jsonOf<{ data: unknown[] }>('/projects', token)
    assert.lengthOf(list.data, 1)

    const a = await get(`/addons/${addon.id}`, token)
    const addonRaw = await a.text()
    assert.equal(a.status, 200)
    assert.notInclude(addonRaw, 'encrypted-blob')
    assert.equal((JSON.parse(addonRaw) as { data: { port: number } }).data.port, 5432)
    assert.equal(await statusOf('/addons/00000000-0000-4000-8000-000000000000', token), 404)
  })

  test('each view needs its scope', async ({ assert }) => {
    const { project } = await fixtures()
    const user = await User.create({
      email: 'v@example.com',
      password: 'a-long-passphrase',
      role: 'viewer',
    })
    const serversOnly = await issue(user, ['servers:read'])
    assert.equal(await statusOf(`/projects/${project.id}`, serversOnly), 403)
    assert.equal(await statusOf('/addons', serversOnly), 403)
    const d = await get('/domains/APP.example.com', serversOnly)
    assert.equal(d.status, 200)
    const domain = (await d.json()) as { data: { upstream: string } }
    assert.equal(domain.data.upstream, '127.0.0.1:8080')
    const projectsOnly = await issue(user, ['projects:read'])
    assert.equal(await statusOf('/domains/app.example.com', projectsOnly), 403)
  })

  test('hosting customers are refused even with a token', async ({ assert }) => {
    await fixtures()
    const pkg = await Package.create({ name: 'Starter', copyMemoryMb: 256, copyCpus: 1 })
    const customer = await Customer.create({ name: 'Acme', packageId: pkg.id, status: 'active' })
    const person = await User.create({
      email: 'c@acme.test',
      password: 'a-long-passphrase',
      role: 'customer',
      customerId: customer.id,
    })
    const token = await issue(person, ['projects:read'])
    assert.equal(await statusOf('/projects', token), 401)
  })
})
