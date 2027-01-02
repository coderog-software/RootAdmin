import db from '@adonisjs/lucid/services/db'
import Customer from '#models/customer'
import Package from '#models/package'
import Project from '#models/project'
import Reseller from '#models/reseller'

/**
 * Hosting customers (M17): package limits and the suspended check. Every
 * operation that creates or grows a customer's resource asks `assertRoom`
 * first, and everything that starts containers asks `assertActive`.
 */

export type Usage = {
  projects: number
  copies: number
  previews: number
  addons: number
  memoryMb: number
  cpus: number
}

export const LIMITS: { key: keyof Usage; column: keyof Package; label: string }[] = [
  { key: 'projects', column: 'maxProjects', label: 'projects' },
  { key: 'copies', column: 'maxCopies', label: 'production copies' },
  { key: 'previews', column: 'maxPreviews', label: 'live previews' },
  { key: 'addons', column: 'maxAddons', label: 'add-ons' },
  { key: 'memoryMb', column: 'maxMemoryMb', label: 'MB of memory' },
  { key: 'cpus', column: 'maxCpus', label: 'CPUs' },
]

const zero = (): Usage => ({ projects: 0, copies: 0, previews: 0, addons: 0, memoryMb: 0, cpus: 0 })
const num = (v: unknown) => (v === null || v === undefined ? null : Number(v))

/** Memory and CPU each running container of a project may use. */
export function perCopy(project: Pick<Project, 'memoryMb' | 'cpus'>, pkg: Package) {
  return {
    memoryMb: num(project.memoryMb) ?? pkg.copyMemoryMb,
    cpus: num(project.cpus) ?? Number(pkg.copyCpus),
  }
}

/** Containers a project runs: production copies, workers and live previews. */
export async function containersOf(project: Project) {
  const [procs, previews] = await Promise.all([
    db.from('processes').where('project_id', project.id).count('* as n').first(),
    livePreviews([project.id]),
  ])
  return { copies: project.replicas, workers: Number(procs?.n ?? 0), previews }
}

async function livePreviews(projectIds: string[]) {
  if (!projectIds.length) return 0
  const row = await db
    .from('deployments')
    .whereIn('project_id', projectIds)
    .where('environment', 'preview')
    .where('status', 'active')
    .count('* as n')
    .first()
  return Number(row?.n ?? 0)
}

/** What one project counts against its customer's package. */
export async function projectUsage(project: Project, pkg: Package): Promise<Usage> {
  const c = await containersOf(project)
  const each = perCopy(project, pkg)
  const units = c.copies + c.workers + c.previews
  return {
    projects: 1,
    copies: c.copies,
    previews: c.previews,
    addons: 0,
    memoryMb: each.memoryMb * units,
    cpus: each.cpus * units,
  }
}

export async function usageOf(customer: Customer, pkg?: Package): Promise<Usage> {
  pkg ??= await Package.findOrFail(customer.packageId)
  const total = zero()
  for (const p of await Project.query().where('customer_id', customer.id)) {
    const u = await projectUsage(p, pkg)
    for (const k of Object.keys(total) as (keyof Usage)[]) total[k] += u[k]
  }
  const addons = await db.from('addons').where('customer_id', customer.id).select('memory_mb')
  total.addons = addons.length
  for (const a of addons) total.memoryMb += num(a.memory_mb) ?? pkg.copyMemoryMb
  total.cpus = Math.round(total.cpus * 100) / 100
  return total
}

/** Limits the usage goes over, each with a readable line. */
export function overLimits(pkg: Package, usage: Usage) {
  const out: { key: keyof Usage; text: string }[] = []
  for (const l of LIMITS) {
    const max = num(pkg[l.column])
    if (max !== null && usage[l.key] > max + 1e-9) {
      out.push({ key: l.key, text: `${usage[l.key]} ${l.label} (package allows ${max})` })
    }
  }
  return out
}

/**
 * Refuse a change that would take a customer over its package. `delta` is
 * what the change adds; limits it does not grow are not checked, so a
 * customer already over (after a downgrade) can still shrink.
 */
export async function assertRoom(customerId: string | null, delta: Partial<Usage>) {
  if (!customerId) return
  const customer = await Customer.findOrFail(customerId)
  assertCustomerActive(customer)
  const pkg = await Package.findOrFail(customer.packageId)
  const now = await usageOf(customer, pkg)
  const after = { ...now }
  for (const [k, v] of Object.entries(delta) as [keyof Usage, number][]) after[k] += v
  const over = overLimits(pkg, after).filter((o) => (delta[o.key] ?? 0) > 0)
  if (over.length) {
    const what = over.map((o) => o.text).join(', ')
    throw new Error(`${customer.name} would go over the ${pkg.name} package: ${what}`)
  }
  if (customer.resellerId) await assertPoolRoom(customer.resellerId, delta)
}

/** What all of a reseller's customers use together, against its pool package. */
export async function resellerUsage(reseller: Reseller): Promise<Usage> {
  const total = zero()
  for (const c of await Customer.query().where('reseller_id', reseller.id)) {
    const u = await usageOf(c)
    for (const k of Object.keys(total) as (keyof Usage)[]) total[k] += u[k]
  }
  total.cpus = Math.round(total.cpus * 100) / 100
  return total
}

/**
 * Refuse a change that would take a reseller's customers, together, over the
 * pool the provider set (M17 part 3). Only limits the change grows count.
 */
export async function assertPoolRoom(resellerId: string, delta: Partial<Usage>) {
  const reseller = await Reseller.findOrFail(resellerId)
  if (reseller.status === 'suspended') throw new Error(`${reseller.name} is suspended`)
  if (!reseller.packageId) return
  const pool = await Package.findOrFail(reseller.packageId)
  const after = await resellerUsage(reseller)
  for (const [k, v] of Object.entries(delta) as [keyof Usage, number][]) after[k] += v
  const over = overLimits(pool, after).filter((o) => (delta[o.key] ?? 0) > 0)
  if (over.length) {
    const what = over.map((o) => o.text.replace('package allows', 'pool allows')).join(', ')
    throw new Error(`${reseller.name}'s customers would go over their pool: ${what}`)
  }
}

export function assertCustomerActive(customer: Customer) {
  if (customer.status === 'suspended') {
    throw new Error(`${customer.name} is suspended; unsuspend the customer first`)
  }
}

/** Refuse to start anything for a suspended customer's project. */
export async function assertActive(project: Pick<Project, 'customerId'>) {
  if (!project.customerId) return
  const customer = await Customer.find(project.customerId)
  if (customer) assertCustomerActive(customer)
}

/** Project ids whose customer is suspended, among those given. */
export async function suspendedProjects(projectIds: string[]) {
  if (!projectIds.length) return new Set<string>()
  const rows = await db
    .from('projects')
    .join('customers', 'customers.id', 'projects.customer_id')
    .whereIn('projects.id', projectIds)
    .where('customers.status', 'suspended')
    .select('projects.id')
  return new Set(rows.map((r) => r.id as string))
}

/** What one more container of a project adds (a copy, worker or preview). */
export async function oneMore(
  project: Project,
  extra: Partial<Usage> = {}
): Promise<Partial<Usage>> {
  if (!project.customerId) return {}
  const customer = await Customer.findOrFail(project.customerId)
  const pkg = await Package.findOrFail(customer.packageId)
  return { ...perCopy(project, pkg), ...extra }
}

export const previewDelta = (project: Project) => oneMore(project, { previews: 1 })

/**
 * Check a change to a customer's project before saving it: `change` edits
 * the (unsaved) model, and what it adds must fit the package. A customer's
 * project always keeps a memory and CPU limit, so the totals hold.
 */
export async function assertProjectChange(project: Project, change: () => void) {
  if (!project.customerId) return change()
  const customer = await Customer.findOrFail(project.customerId)
  const pkg = await Package.findOrFail(customer.packageId)
  const before = await projectUsage(project, pkg)
  change()
  if (project.memoryMb === null || project.cpus === null) {
    throw new Error("A hosting customer's project needs a memory and CPU limit")
  }
  const after = await projectUsage(project, pkg)
  const delta: Partial<Usage> = {}
  for (const k of Object.keys(after) as (keyof Usage)[]) delta[k] = after[k] - before[k]
  await assertRoom(customer.id, delta)
}

/** Limits a new project or add-on of a customer starts with. */
export async function startingLimits(customerId: string) {
  const customer = await Customer.findOrFail(customerId)
  const pkg = await Package.findOrFail(customer.packageId)
  return { memoryMb: pkg.copyMemoryMb, cpus: Number(pkg.copyCpus) }
}

/**
 * What the agent needs to keep a customer's processes in one systemd slice
 * (M19): the customer's id (16 hex characters) and the package's totals.
 * Undefined for projects and add-ons that belong to no customer.
 */
export type Tenant = { id: string; memoryMb: number; cpus: number; network?: true }

/**
 * How a customer is kept apart (M19). 'native': each project as its own
 * Linux user, all in the customer's slice. 'container': every project in
 * Docker, on a private network of the customer's own, in the same slice.
 */
export const CUSTOMER_ISOLATIONS = ['native', 'container'] as const
export type CustomerIsolation = (typeof CUSTOMER_ISOLATIONS)[number]

/** Whether a customer's projects must build and run in containers. */
export async function inContainers(customerId: string | null) {
  if (!customerId) return false
  const customer = await Customer.find(customerId)
  return customer?.isolation === 'container'
}

export async function tenantFor(customerId: string | null): Promise<Tenant | undefined> {
  if (!customerId) return undefined
  const customer = await Customer.find(customerId)
  if (!customer) return undefined
  const pkg = await Package.find(customer.packageId)
  return {
    id: customer.id.replaceAll('-', '').toLowerCase().slice(0, 16),
    memoryMb: num(pkg?.maxMemoryMb) ?? 0,
    cpus: num(pkg?.maxCpus) ?? 0,
    ...(customer.isolation === 'container' ? { network: true as const } : {}),
  }
}

/** Spread into an agent job's arguments: `{ tenant }` for a customer, else nothing. */
export async function tenantArg(customerId: string | null) {
  const tenant = await tenantFor(customerId)
  return tenant ? { tenant } : {}
}
