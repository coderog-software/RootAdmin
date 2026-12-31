import vine from '@vinejs/vine'
import Connection from '#models/connection'
import { defineOperation } from '#app/operations/registry'
import { addRecords, checkRecords, refreshZones, replaceRecord } from '#services/dns'
import { PROVIDERS, PROVIDER_IDS, type ProviderId } from '#services/dns_providers'
import { HOSTNAME } from '#services/edge'

/**
 * DNS providers and the records RootAdmin needs there. Admins only: a login
 * for a DNS provider can move a company's sites and mail.
 */

const write = { scope: 'dns:write', minRole: 'admin', version: 1, maxAttempts: 1 } as const
const read = { scope: 'dns:read', minRole: 'admin', version: 1, maxAttempts: 1 } as const
const secret = () =>
  vine
    .string()
    .trim()
    .minLength(8)
    .maxLength(2048)
    .regex(/^[\x21-\x7e]+$/)
const nameRule = () =>
  vine
    .string()
    .trim()
    .toLowerCase()
    .maxLength(253)
    .regex(new RegExp(`^(\\*\\.)?${HOSTNAME.source.replace(/^\^/, '')}`, HOSTNAME.flags))
const domainField = {
  name: 'domain',
  label: 'Domain',
  type: 'text',
  help: 'A site, a mail domain or a mail server name that RootAdmin uses, e.g. example.com',
} as const
const idField = { name: 'connectionId', label: 'Connection id', type: 'text' } as const

async function find(id: string) {
  const row = await Connection.find(id)
  if (!row) throw new Error('This connection does not exist any more')
  return row
}

defineOperation({
  ...write,
  name: 'connection.set',
  title: 'Connect a DNS provider',
  description:
    'Saves the login of a DNS provider, after trying it, so RootAdmin can add the records that sites and email need. The login is stored encrypted and never shown again. With "auto" on, missing records are added by themselves when a domain is added; records that exist are never changed that way. Give a connection id to change one.',
  risk: 'high',
  input: vine.create({
    connectionId: vine.string().uuid().optional(),
    provider: vine.enum(PROVIDER_IDS).optional(),
    name: vine.string().trim().minLength(1).maxLength(80).optional(),
    keyId: secret().optional(),
    token: secret().optional(),
    auto: vine.boolean().optional(),
  }),
  fields: [
    { ...idField, optional: true, help: 'To change a connection. Empty for a new one.' },
    {
      name: 'provider',
      label: 'Provider',
      type: 'select',
      options: PROVIDER_IDS,
      optional: true,
      help: 'Needed for a new connection',
    },
    { name: 'name', label: 'Name', type: 'text', optional: true },
    {
      name: 'keyId',
      label: 'Key id',
      type: 'text',
      optional: true,
      help: 'Only Route 53 (access key ID) and Porkbun (API key)',
    },
    {
      name: 'token',
      label: 'Token or secret key',
      type: 'text',
      optional: true,
      sensitive: true,
      help: 'Needed for a new connection',
    },
    {
      name: 'auto',
      label: 'Add missing records automatically',
      type: 'boolean',
      optional: true,
    },
  ],
  idempotent: true,
  timeoutMs: 180_000,
  async run(input: {
    connectionId?: string
    provider?: ProviderId
    name?: string
    keyId?: string
    token?: string
    auto?: boolean
  }) {
    const row = input.connectionId ? await find(input.connectionId) : new Connection()
    if (row.provider && input.provider && row.provider !== input.provider) {
      throw new Error('A connection keeps its provider; add another one')
    }
    const provider = (row.provider as ProviderId | undefined) ?? input.provider
    if (!provider) throw new Error('Choose a provider')
    const info = PROVIDERS[provider]
    if (!input.connectionId && !input.token) throw new Error(`Enter the ${info.token}`)
    if (input.keyId && !input.token) throw new Error(`Enter the ${info.token} too`)
    if (input.token && info.keyId && !input.keyId) throw new Error(`Enter the ${info.keyId} too`)
    row.merge({
      provider,
      name: input.name ?? row.name ?? info.label,
      auto: input.auto ?? row.auto ?? true,
    })
    if (input.token) {
      row.auth = 'token'
      row.setCredential({
        token: input.token,
        ...(info.keyId ? { keyId: input.keyId } : {}),
      })
      // Try it on a copy: a login that does not work never replaces one that does.
      const trial = new Connection()
      trial.merge({ provider, name: row.name, credential: row.credential })
      const zones = await refreshZones(trial)
      if (!zones.length) {
        throw new Error(`${info.label} accepts this login, but it has no domains. ${info.help}`)
      }
      row.merge({ zones: trial.zones, checkedAt: trial.checkedAt, lastError: null })
    }
    await row.save()
    return {
      connectionId: row.id,
      provider: info.label,
      name: row.name,
      auto: Boolean(row.auto),
      domains: row.zoneList.map((z) => z.name),
    }
  },
})

defineOperation({
  ...read,
  name: 'connection.check',
  title: 'Check a DNS provider',
  description: 'Signs in to a connected DNS provider and lists the domains it can change.',
  risk: 'low',
  input: vine.create({ connectionId: vine.string().uuid() }),
  fields: [idField],
  idempotent: true,
  timeoutMs: 180_000,
  async run(input: { connectionId: string }) {
    const row = await find(input.connectionId)
    const zones = await refreshZones(row)
    return { name: row.name, domains: zones.map((z) => z.name) }
  },
})

defineOperation({
  ...write,
  name: 'connection.remove',
  title: 'Disconnect a DNS provider',
  description:
    'Deletes the stored login. Records that were added stay. Also delete the token at the provider.',
  risk: 'medium',
  input: vine.create({ connectionId: vine.string().uuid() }),
  fields: [idField],
  idempotent: true,
  async run(input: { connectionId: string }) {
    const row = await Connection.find(input.connectionId)
    await row?.delete()
    return { removed: Boolean(row), name: row?.name ?? null }
  },
})

const input = () => vine.create({ domain: nameRule() })

defineOperation({
  ...read,
  name: 'dns.records.check',
  title: 'Compare DNS records',
  description:
    'Compares the records a site, mail domain or mail server needs with what is at the connected DNS provider. Changes nothing.',
  risk: 'low',
  input: input(),
  fields: [domainField],
  idempotent: true,
  timeoutMs: 180_000,
  run: (i: { domain: string }) => checkRecords(i.domain),
})

defineOperation({
  ...write,
  name: 'dns.records.add',
  title: 'Add missing DNS records',
  description:
    'Adds the records a site, mail domain or mail server needs at the connected DNS provider. Records that exist with another value are left as they are and listed.',
  risk: 'medium',
  input: input(),
  fields: [domainField],
  idempotent: true,
  timeoutMs: 180_000,
  run: (i: { domain: string }) => addRecords(i.domain),
})

defineOperation({
  ...write,
  name: 'dns.records.replace',
  title: 'Change a DNS record',
  description:
    'Changes one record that exists with another value at the DNS provider. Visitors or mail that go to the old place then come to this server. The answer holds the old value.',
  risk: 'high',
  input: vine.create({
    domain: nameRule(),
    record: vine.enum(['a', 'mx', 'spf', 'dkim', 'dmarc', 'imaps', 'submissions']),
  }),
  fields: [
    domainField,
    {
      name: 'record',
      label: 'Record',
      type: 'select',
      options: ['a', 'mx', 'spf', 'dkim', 'dmarc', 'imaps', 'submissions'],
    },
  ],
  idempotent: true,
  timeoutMs: 180_000,
  run: (i: { domain: string; record: string }) => replaceRecord(i.domain, i.record),
})
