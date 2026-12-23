import Addon from '#models/addon'
import type Customer from '#models/customer'
import Project from '#models/project'
import { listCustomers } from '#app/operations/customers'
import { LIMITS } from '#services/customer_limits'
import { peopleOf } from '#services/tenant_invites'
import Server from '#models/server'
import { resellerServerIds } from '#services/domain_claims'

/**
 * Props for the customer pages (M17), shared by the provider's staff and a
 * reseller's people. `area` says who is looking: a reseller sees only its
 * own customers and packages, and no provider-only actions.
 */
export type Area = 'staff' | 'reseller'

export const limitsView = () =>
  LIMITS.map((l) => ({ key: l.key, column: l.column, label: l.label }))

export async function customersPage(area: Area, resellerId: string | null) {
  const list = await listCustomers(resellerId ? { resellerId } : {})
  return {
    area,
    // Staff add their own customers here; resellers' customers live on the reseller's page.
    packages: list.packages.filter((p) => p.resellerId === resellerId),
    customers: list.customers,
    limits: limitsView(),
  }
}

export async function customerPage(area: Area, customer: Customer) {
  const owner = customer.resellerId ?? null
  const list = await listCustomers(area === 'reseller' && owner ? { resellerId: owner } : {})
  const [projects, addons, others] = await Promise.all([
    Project.query().where('customer_id', customer.id).orderBy('name'),
    Addon.query().where('customer_id', customer.id).orderBy('name'),
    area === 'staff'
      ? Project.query().whereNull('customer_id').select('id', 'name').orderBy('name')
      : Promise.resolve([] as Project[]),
  ])
  return {
    area,
    customer: list.customers.find((c) => c.id === customer.id)!,
    packages: list.packages.filter((p) => p.resellerId === owner),
    limits: limitsView(),
    projects: projects.map((p) => ({
      id: p.id,
      name: p.name,
      replicas: p.replicas,
      memoryMb: p.memoryMb,
      cpus: p.cpus === null ? null : Number(p.cpus),
    })),
    addons: addons.map((a) => ({ id: a.id, name: a.name, kind: a.kind, memoryMb: a.memoryMb })),
    unassigned: others.map((p) => ({ id: p.id, name: p.name })),
    // Where a reseller may create this customer's projects (M17 part 3).
    servers: await serversFor(area, owner),
    ...(await peopleOf({ customerId: customer.id })),
  }
}

async function serversFor(area: Area, resellerId: string | null) {
  if (area !== 'reseller' || !resellerId) return []
  const ids = await resellerServerIds(resellerId)
  if (!ids.length) return []
  const servers = await Server.query().whereIn('id', ids).orderBy('name')
  return servers.map((x) => ({ id: x.id, name: x.name }))
}
