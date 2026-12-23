import db from '@adonisjs/lucid/services/db'
import type { OperationDefinition } from '#app/operations/registry'
import type { Actor } from '#services/actor'

/**
 * What a hosting customer's people may request (M17 part 2). Default deny:
 * only these operations, only these input fields, and every id in the input
 * must belong to the person's customer. Domains, servers, secrets, backups
 * and new projects stay with the provider.
 */
export type Check = { table: 'projects' | 'addons' | 'builds' | 'cron_jobs'; field: string }

const project: Check = { table: 'projects', field: 'projectId' }
const addon: Check = { table: 'addons', field: 'addonId' }

export const CUSTOMER_OPERATIONS: Record<string, { fields: string[]; owns: Check[] }> = {
  'project.build': { fields: ['projectId', 'branch', 'commit'], owns: [project] },
  'project.deploy': {
    fields: ['projectId', 'buildId', 'environment'],
    owns: [project, { table: 'builds', field: 'buildId' }],
  },
  'project.scale': { fields: ['projectId', 'replicas'], owns: [project] },
  'project.undeploy': { fields: ['projectId', 'environment', 'branch'], owns: [project] },
  // No domains: a customer could otherwise claim any hostname on the server.
  'project.configure': {
    fields: ['projectId', 'containerPort', 'autoDeploy', 'healthPath', 'memoryMb', 'cpus'],
    owns: [project],
  },
  'project.env.set': { fields: ['projectId', 'environment', 'key', 'value'], owns: [project] },
  'project.env.unset': { fields: ['projectId', 'environment', 'key'], owns: [project] },
  'project.sleep.set': { fields: ['projectId', 'minutes'], owns: [project] },
  'project.sleep': { fields: ['projectId', 'deploymentId'], owns: [project] },
  'project.wake': { fields: ['projectId', 'deploymentId'], owns: [project] },
  'project.process.set': { fields: ['projectId', 'name', 'command'], owns: [project] },
  'project.process.remove': { fields: ['projectId', 'name'], owns: [project] },
  'project.cron.set': {
    fields: ['projectId', 'name', 'schedule', 'command', 'timeoutSeconds', 'enabled'],
    owns: [project],
  },
  'project.cron.remove': { fields: ['projectId', 'name'], owns: [project] },
  'project.cron.run': { fields: ['cronJobId'], owns: [{ table: 'cron_jobs', field: 'cronJobId' }] },
  'addon.restart': { fields: ['addonId'], owns: [addon] },
  'addon.link': { fields: ['addonId', 'projectId', 'prefix'], owns: [addon, project] },
  'addon.unlink': { fields: ['addonId', 'projectId'], owns: [addon, project] },
}

export const customerOperationNames = () => Object.keys(CUSTOMER_OPERATIONS)

/** Before the input is read: is this operation open to customers at all? */
export function denyCustomerOperation(def: OperationDefinition, actor: Actor): string | null {
  if (!actor.customerId) return null
  if (!CUSTOMER_OPERATIONS[def.name] || actor.kind !== 'human') {
    return 'Not available to customer accounts'
  }
  return null
}

/** The customer that owns a row, following builds and cron jobs to their project. */
async function ownerOf(check: Check, id: unknown): Promise<string | null | undefined> {
  if (typeof id !== 'string' && typeof id !== 'number') return undefined
  if (check.table === 'projects' || check.table === 'addons') {
    const row = await db.from(check.table).where('id', id).select('customer_id').first()
    return row ? (row.customer_id as string | null) : undefined
  }
  const row = await db
    .from(check.table)
    .join('projects', 'projects.id', `${check.table}.project_id`)
    .where(`${check.table}.id`, id)
    .select('projects.customer_id')
    .first()
  return row ? (row.customer_id as string | null) : undefined
}

/** After validation: only allowed fields, and everything named is the customer's. */
export async function denyCustomerInput(
  name: string,
  input: Record<string, unknown>,
  actor: Actor
): Promise<string | null> {
  if (!actor.customerId) return null
  const rule = CUSTOMER_OPERATIONS[name]
  if (!rule) return 'Not available to customer accounts'
  const extra = Object.keys(input).filter((k) => input[k] !== undefined && !rule.fields.includes(k))
  if (extra.length) return `Customer accounts cannot set ${extra.join(', ')}`
  for (const check of rule.owns) {
    const value = input[check.field]
    if (value === undefined) continue
    // Same answer for "not found" and "someone else's", so ids cannot be probed.
    if ((await ownerOf(check, value)) !== actor.customerId) return 'Not found'
  }
  return null
}
