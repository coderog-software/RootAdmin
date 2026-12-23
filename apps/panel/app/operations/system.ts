import os from 'node:os'
import vine from '@vinejs/vine'
import { defineOperation } from '#app/operations/registry'
import { maintenanceMode, settings } from '#services/settings'
import { AuditLog } from '#services/audit_log'
import { runningVersion } from '#services/updates'

/**
 * Built-in operations. Real infrastructure operations (deploys, servers,
 * domains) are added by later modules in the same way.
 */

defineOperation({
  name: 'system.health',
  version: 1,
  title: 'Check panel health',
  description: 'Reports uptime, memory and load of the RootAdmin panel host. Read-only.',
  scope: 'servers:read',
  minRole: 'viewer',
  risk: 'low',
  input: vine.create({}),
  fields: [],
  idempotent: true,
  maxAttempts: 3,
  async run() {
    const maintenance = await maintenanceMode()
    const mem = process.memoryUsage()
    return {
      uptimeSeconds: Math.round(process.uptime()),
      version: runningVersion() ?? 'development',
      node: process.version,
      platform: `${os.platform()} ${os.release()}`,
      loadAverage: os.loadavg().map((n) => Math.round(n * 100) / 100),
      memoryMb: {
        rss: Math.round(mem.rss / 1048576),
        heapUsed: Math.round(mem.heapUsed / 1048576),
      },
      maintenance: maintenance.enabled,
    }
  },
})

defineOperation({
  name: 'system.maintenance.set',
  version: 1,
  title: 'Set maintenance mode',
  description: 'Shows a maintenance notice to everyone using the panel.',
  scope: 'servers:write',
  minRole: 'admin',
  risk: 'high',
  input: vine.create({
    enabled: vine.boolean(),
    message: vine.string().trim().maxLength(200).optional(),
  }),
  fields: [
    { name: 'enabled', label: 'Maintenance mode on', type: 'boolean' },
    {
      name: 'message',
      label: 'Notice',
      type: 'text',
      help: 'Shown at the top of every page',
      optional: true,
    },
  ],
  idempotent: true,
  maxAttempts: 3,
  async run(input: { enabled: boolean; message?: string }) {
    const value = {
      enabled: input.enabled,
      message: input.enabled ? (input.message ?? null) : null,
    }
    await settings.set('maintenance_mode', value)
    return value
  },
})

defineOperation({
  name: 'audit.verify',
  version: 1,
  title: 'Verify the audit trail',
  description: 'Recomputes every hash in the audit chain to detect edited or deleted events.',
  scope: 'operations:read',
  minRole: 'admin',
  risk: 'low',
  input: vine.create({}),
  fields: [],
  idempotent: true,
  maxAttempts: 1,
  timeoutMs: 5 * 60_000,
  run: () => AuditLog.verify(),
})
