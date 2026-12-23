import db from '@adonisjs/lucid/services/db'
import type { OperationDefinition } from '#app/operations/registry'
import { CUSTOMER_OPERATIONS } from '#app/operations/customer_access'
import { assertPublicRepo, claimCovers } from '#services/domain_claims'
import { normalizeHostname } from '#services/edge'
import type { Actor } from '#services/actor'

/**
 * What a reseller's people may request (M17 part 3). Default deny: only
 * these operations, only these input fields, every id named must be the
 * reseller's own (directly, or through one of its customers), and
 * `resellerId` is always set to theirs. Projects go only on servers the
 * provider assigned, and domains only under ones the reseller proved it
 * controls. Servers, other domains and everything else stay with the provider.
 */
type Table =
  | 'packages'
  | 'customers'
  | 'domain_claims'
  | 'projects'
  | 'addons'
  | 'builds'
  | 'cron_jobs'
  | 'servers'
type Check = { table: Table; field: string }
type Rule = { fields: string[]; owns: Check[]; mine?: boolean; requires?: string[] }

const pkg: Check = { table: 'packages', field: 'packageId' }
const customer: Check = { table: 'customers', field: 'customerId' }
const project: Check = { table: 'projects', field: 'projectId' }
const claim: Check = { table: 'domain_claims', field: 'claimId' }

const PACKAGE_FIELDS = [
  'packageId',
  'name',
  'description',
  'maxProjects',
  'maxCopies',
  'maxPreviews',
  'maxAddons',
  'maxMemoryMb',
  'maxCpus',
  'copyMemoryMb',
  'copyCpus',
]

/** Everything a customer may do on its projects, the reseller may do on its customers' ones. */
const viaCustomers: Record<string, Rule> = Object.fromEntries(
  Object.entries(CUSTOMER_OPERATIONS).map(([name, rule]) => [
    name,
    { fields: rule.fields, owns: rule.owns.map((c) => ({ table: c.table, field: c.field })) },
  ])
)

const RESELLER_OPERATIONS: Record<string, Rule> = {
  ...viaCustomers,
  // Domains are allowed here, but only under the reseller's verified claims (checked below).
  'project.configure': {
    fields: [
      ...CUSTOMER_OPERATIONS['project.configure'].fields,
      'productionDomain',
      'previewDomain',
    ],
    owns: [project],
  },
  'project.create': {
    fields: ['name', 'repoUrl', 'branch', 'serverId', 'rootDir', 'gitToken', 'customerId'],
    owns: [customer, { table: 'servers', field: 'serverId' }],
    requires: ['customerId'],
  },
  'project.delete': { fields: ['projectId', 'deleteData'], owns: [project] },
  'package.set': { fields: [...PACKAGE_FIELDS, 'resellerId'], owns: [pkg], mine: true },
  'package.remove': { fields: ['packageId'], owns: [pkg] },
  'customer.set': {
    fields: ['customerId', 'name', 'packageId', 'email', 'externalRef', 'notes', 'resellerId'],
    owns: [customer, pkg],
    mine: true,
  },
  'customer.remove': { fields: ['customerId'], owns: [customer] },
  'customer.suspend': { fields: ['customerId', 'reason'], owns: [customer] },
  'customer.unsuspend': { fields: ['customerId'], owns: [customer] },
  'reseller.brand.set': {
    fields: ['resellerId', 'brandName', 'brandColor', 'logo', 'supportEmail', 'supportUrl'],
    owns: [],
    mine: true,
  },
  'domain.claim': { fields: ['resellerId', 'hostname'], owns: [], mine: true },
  'domain.claim.verify': { fields: ['claimId'], owns: [claim] },
  'domain.claim.remove': { fields: ['claimId'], owns: [claim] },
}

export const resellerOperationNames = () => Object.keys(RESELLER_OPERATIONS)

/** Before the input is read: is this operation open to resellers at all? */
export function denyResellerOperation(def: OperationDefinition, actor: Actor): string | null {
  if (!actor.resellerId) return null
  if (!RESELLER_OPERATIONS[def.name] || actor.kind !== 'human') {
    return 'Not available to reseller accounts'
  }
  return null
}

/** The reseller a row belongs to: directly, or through the customer that owns it. */
async function resellerOf(table: Table, id: string, me: string): Promise<string | null> {
  switch (table) {
    case 'packages':
    case 'customers':
    case 'domain_claims': {
      const row = await db.from(table).where('id', id).select('reseller_id').first()
      return row?.reseller_id ?? null
    }
    case 'projects':
    case 'addons': {
      const row = await db
        .from(table)
        .join('customers', 'customers.id', `${table}.customer_id`)
        .where(`${table}.id`, id)
        .select('customers.reseller_id')
        .first()
      return row?.reseller_id ?? null
    }
    case 'builds':
    case 'cron_jobs': {
      const row = await db
        .from(table)
        .join('projects', 'projects.id', `${table}.project_id`)
        .join('customers', 'customers.id', 'projects.customer_id')
        .where(`${table}.id`, id)
        .select('customers.reseller_id')
        .first()
      return row?.reseller_id ?? null
    }
    case 'servers': {
      const row = await db
        .from('reseller_servers')
        .where('reseller_id', me)
        .where('server_id', id)
        .first()
      return row ? me : null
    }
  }
}

/**
 * After validation: only allowed fields, everything named is the reseller's,
 * and new packages, customers and claims are filed under it. Mutates `input`.
 */
export async function denyResellerInput(
  name: string,
  input: Record<string, unknown>,
  actor: Actor
): Promise<string | null> {
  const me = actor.resellerId
  if (!me) return null
  const rule = RESELLER_OPERATIONS[name]
  if (!rule) return 'Not available to reseller accounts'
  const reseller = await db.from('resellers').where('id', me).select('status').first()
  if (!reseller) return 'Not available to reseller accounts'
  if (reseller.status === 'suspended') return 'Your reseller account is suspended'

  const extra = Object.keys(input).filter((k) => input[k] !== undefined && !rule.fields.includes(k))
  if (extra.length) return `Reseller accounts cannot set ${extra.join(', ')}`
  const missing = (rule.requires ?? []).filter((k) => input[k] === undefined || input[k] === null)
  if (missing.length) return `Reseller accounts must set ${missing.join(', ')}`
  if (input.resellerId !== undefined && input.resellerId !== me) return 'Not found'
  for (const check of rule.owns) {
    const value = input[check.field]
    if (value === undefined || value === null) continue
    // Same answer for "not found" and "someone else's", so ids cannot be probed.
    if ((await resellerOf(check.table, String(value), me)) !== me) return 'Not found'
  }

  for (const field of ['productionDomain', 'previewDomain']) {
    const value = input[field]
    if (typeof value !== 'string') continue
    const host = normalizeHostname(value)
    if (!host || !(await claimCovers(me, host))) {
      return `Verify that you control ${value} first (Team and brand > Domains)`
    }
  }
  if (name === 'project.create' && typeof input.repoUrl === 'string') {
    try {
      await assertPublicRepo(input.repoUrl)
    } catch (error) {
      return (error as Error).message
    }
  }
  if (rule.mine) input.resellerId = me
  return null
}
