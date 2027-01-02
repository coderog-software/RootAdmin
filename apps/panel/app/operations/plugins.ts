import vine from '@vinejs/vine'
import { randomBytes } from 'node:crypto'
import { DateTime } from 'luxon'
import env from '#start/env'
import Plugin from '#models/plugin'
import User from '#models/user'
import { defineOperation } from '#app/operations/registry'
import {
  checkPluginUrl,
  fetchManifest,
  manifestHash,
  operationName,
  syncPlugins,
  type PluginManifest,
} from '#services/plugins'
import { safeRequest } from '#services/safe_http'

/**
 * Plugin management (M18, ADR 0039). Admins only: installing a plugin
 * creates an AI-agent user for it and hands it a token, so it is as
 * sensitive as creating an agent.
 */

const summary = (p: Plugin, m: PluginManifest = p.approved) => ({
  pluginId: p.id,
  slug: p.slug,
  name: m.name,
  version: m.version,
  enabled: p.enabled,
  operations: m.operations.map((o) => operationName(p.slug, o.name)),
  events: m.events,
  scopes: m.scopes,
})

async function find(pluginId: string) {
  const p = await Plugin.find(pluginId)
  if (!p) throw new Error('No such plugin')
  return p
}

async function setAgentEnabled(p: Plugin, enabled: boolean) {
  if (!p.agentUserId) return
  const agent = await User.find(p.agentUserId)
  if (!agent) return
  agent.disabledAt = enabled ? null : DateTime.now()
  await agent.save()
}

defineOperation({
  name: 'plugin.install',
  version: 1,
  title: 'Install a plugin',
  description:
    'Reads the plugin manifest at <url>/rootadmin-plugin.json, creates an AI-agent user for the plugin with the scopes it asks for, and pairs with it using the setup code it printed when it started. Its operations then appear as plugin.<id>.<name>.',
  scope: 'team:admin',
  minRole: 'admin',
  risk: 'high',
  input: vine.create({
    url: vine.string().trim().maxLength(500),
    setupCode: vine.string().trim().maxLength(40),
    privateOk: vine.boolean().optional(),
  }),
  fields: [
    {
      name: 'url',
      label: 'Plugin URL',
      type: 'text',
      help: 'e.g. https://hello.plugins.example.com',
    },
    {
      name: 'setupCode',
      label: 'Setup code',
      type: 'text',
      sensitive: true,
      help: 'The plugin prints it when it starts.',
    },
    {
      name: 'privateOk',
      label: 'It runs on a private or loopback address',
      type: 'boolean',
      optional: true,
    },
  ],
  idempotent: false,
  maxAttempts: 1,
  async run(input: { url: string; setupCode: string; privateOk?: boolean }, ctx) {
    const privateOk = input.privateOk === true
    const url = checkPluginUrl(input.url, privateOk)
    const manifest = await fetchManifest(url, privateOk)
    if (await Plugin.findBy('slug', manifest.id)) {
      throw new Error(`A plugin "${manifest.id}" is installed already`)
    }

    const agent = await User.create({
      kind: 'agent',
      role: 'member',
      fullName: `Plugin: ${manifest.name}`.slice(0, 80),
      description: `Acts for the "${manifest.id}" plugin at ${url}`.slice(0, 255),
      email: `plugin-${randomBytes(8).toString('hex')}@agents.rootadmin.invalid`,
      password: randomBytes(32).toString('base64url'),
    })
    const plugin = new Plugin()
    plugin.merge({
      slug: manifest.id,
      name: manifest.name,
      version: manifest.version,
      url,
      privateOk,
      enabled: true,
      manifest: JSON.stringify(manifest),
      manifestHash: manifestHash(manifest),
      agentUserId: agent.id,
      createdById: ctx.actor.id,
    })
    const secret = randomBytes(32).toString('base64url')
    plugin.setSecret(secret)
    await plugin.save()

    try {
      const token = await User.accessTokens.create(agent, manifest.scopes, {
        name: `plugin ${manifest.id}`,
      })
      const res = await safeRequest(`${url}/connect`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
        body: JSON.stringify({
          setupCode: input.setupCode,
          pluginId: plugin.id,
          secret,
          token: token.value!.release(),
          panelUrl: env.get('APP_URL'),
        }),
        timeoutMs: 15_000,
        maxBytes: 16 * 1024,
        privateOk,
      })
      if (res.status === 403) throw new Error('The plugin refused the setup code')
      if (res.status === 409) {
        throw new Error('The plugin is paired with a panel already; reset it to pair again')
      }
      if (res.status !== 200) throw new Error(`The plugin answered ${res.status} when pairing`)
    } catch (error) {
      await plugin.delete()
      for (const t of await User.accessTokens.all(agent)) {
        await User.accessTokens.delete(agent, t.identifier)
      }
      await agent.delete()
      throw error
    }
    await syncPlugins()
    return summary(plugin, manifest)
  },
})

defineOperation({
  name: 'plugin.refresh',
  version: 1,
  title: 'Check a plugin for changes',
  description:
    'Reads the plugin manifest again. A changed manifest is kept aside until an admin approves it with plugin.approve; until then the approved one stays in use.',
  scope: 'team:admin',
  minRole: 'admin',
  risk: 'low',
  input: vine.create({ pluginId: vine.string().uuid() }),
  fields: [{ name: 'pluginId', label: 'Plugin id', type: 'text' }],
  idempotent: true,
  async run(input: { pluginId: string }) {
    const p = await find(input.pluginId)
    const next = await fetchManifest(p.url, p.privateOk)
    if (next.id !== p.slug)
      throw new Error(`The plugin now calls itself "${next.id}"; install it again`)
    const hash = manifestHash(next)
    if (hash === p.manifestHash) {
      p.pendingManifest = null
      await p.save()
      return { changed: false }
    }
    p.pendingManifest = JSON.stringify(next)
    await p.save()
    const before = new Set(p.approved.operations.map((o) => o.name))
    const after = new Set(next.operations.map((o) => o.name))
    return {
      changed: true,
      version: { from: p.version, to: next.version },
      added: [...after].filter((n) => !before.has(n)),
      removed: [...before].filter((n) => !after.has(n)),
      newScopes: next.scopes.filter((s) => !p.approved.scopes.includes(s)),
      events: next.events,
    }
  },
})

defineOperation({
  name: 'plugin.approve',
  version: 1,
  title: 'Approve a plugin change',
  description:
    "Puts a plugin's changed manifest (from plugin.refresh) into use. A change that asks for more scopes is refused: remove the plugin and install it again so the new scopes are granted on purpose.",
  scope: 'team:admin',
  minRole: 'admin',
  risk: 'medium',
  input: vine.create({ pluginId: vine.string().uuid() }),
  fields: [{ name: 'pluginId', label: 'Plugin id', type: 'text' }],
  idempotent: false,
  async run(input: { pluginId: string }) {
    const p = await find(input.pluginId)
    const next = p.pending
    if (!next) throw new Error('No change is waiting; run plugin.refresh first')
    const more = next.scopes.filter((s) => !p.approved.scopes.includes(s))
    if (more.length) {
      throw new Error(
        `The change asks for more scopes (${more.join(', ')}): remove and install it again`
      )
    }
    p.merge({
      manifest: JSON.stringify(next),
      manifestHash: manifestHash(next),
      name: next.name,
      version: next.version,
      pendingManifest: null,
    })
    await p.save()
    await syncPlugins()
    return summary(p, next)
  },
})

defineOperation({
  name: 'plugin.set',
  version: 1,
  title: 'Turn a plugin on or off',
  description:
    'Off: its operations disappear, it gets no events and its token stops working. On: all of that comes back.',
  scope: 'team:admin',
  minRole: 'admin',
  risk: 'medium',
  input: vine.create({ pluginId: vine.string().uuid(), enabled: vine.boolean() }),
  fields: [
    { name: 'pluginId', label: 'Plugin id', type: 'text' },
    { name: 'enabled', label: 'Enabled', type: 'boolean' },
  ],
  idempotent: true,
  async run(input: { pluginId: string; enabled: boolean }) {
    const p = await find(input.pluginId)
    p.enabled = input.enabled
    await p.save()
    await setAgentEnabled(p, input.enabled)
    await syncPlugins()
    return summary(p)
  },
})

defineOperation({
  name: 'plugin.remove',
  version: 1,
  title: 'Remove a plugin',
  description:
    'Removes the plugin and its operations, revokes its tokens and turns off its AI-agent user (kept for the audit trail).',
  scope: 'team:admin',
  minRole: 'admin',
  risk: 'high',
  input: vine.create({ pluginId: vine.string().uuid() }),
  fields: [{ name: 'pluginId', label: 'Plugin id', type: 'text' }],
  idempotent: false,
  async run(input: { pluginId: string }) {
    const p = await find(input.pluginId)
    const agent = p.agentUserId ? await User.find(p.agentUserId) : null
    if (agent) {
      for (const t of await User.accessTokens.all(agent)) {
        await User.accessTokens.delete(agent, t.identifier)
      }
      agent.disabledAt = DateTime.now()
      await agent.save()
    }
    await p.delete()
    await syncPlugins()
    return { removed: p.slug }
  },
})
