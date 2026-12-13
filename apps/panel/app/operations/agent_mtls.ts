import vine from '@vinejs/vine'
import { defineOperation } from '#app/operations/registry'
import Server from '#models/server'
import { settings } from '#services/settings'
import { REQUIRED_KEY, mtlsUrl } from '#services/agent_tls'

defineOperation({
  name: 'security.agent_mtls.set',
  version: 1,
  title: 'Require mutual TLS for server agents',
  description:
    'When on, an agent credential is refused unless it comes over the mutual TLS listener with the certificate pinned for that server. Agents that have not registered a certificate yet can still do that, and nothing else. Needs AGENT_MTLS_PORT.',
  scope: 'servers:write',
  minRole: 'admin',
  risk: 'high',
  input: vine.create({ required: vine.boolean() }),
  fields: [{ name: 'required', label: 'Require mutual TLS', type: 'boolean' }],
  idempotent: true,
  maxAttempts: 1,
  async run(input: { required: boolean }) {
    if (input.required && !mtlsUrl()) {
      throw new Error('Set AGENT_MTLS_PORT first: the mutual TLS listener is off')
    }
    await settings.set(REQUIRED_KEY, input.required)
    const rows = await Server.query()
      .whereNotNull('enrolled_at')
      .whereNull('disabled_at')
      .whereNull('agent_cert_pin')
      .count('* as total')
    const waiting = Number(rows[0].$extras.total)
    return { required: input.required, serversWithoutCertificate: waiting }
  },
})
