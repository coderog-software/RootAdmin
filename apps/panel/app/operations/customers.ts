import vine from '@vinejs/vine'
import db from '@adonisjs/lucid/services/db'
import Customer from '#models/customer'
import Package from '#models/package'
import Project from '#models/project'
import Reseller from '#models/reseller'
import Server from '#models/server'
import { defineOperation, type FieldSpec } from '#app/operations/registry'
import {
  LIMITS,
  assertCustomerActive,
  assertPoolRoom,
  assertRoom,
  CUSTOMER_ISOLATIONS,
  type CustomerIsolation,
  overLimits,
  projectUsage,
  usageOf,
} from '#services/customer_limits'
import { suspendCustomer, unsuspendCustomer } from '#services/customers'

/**
 * Hosting customers and packages (M17 part 1). The provider's admins (and
 * a billing system such as WHMCS, through an admin token) manage them;
 * customers do not sign in yet.
 */

const limit = () => vine.number().withoutDecimals().min(0).max(1_000_000).nullable().optional()

const packageFields: FieldSpec[] = [
  { name: 'name', label: 'Name', type: 'text', help: 'e.g. Starter' },
  { name: 'description', label: 'Description', type: 'text', optional: true },
  ...LIMITS.map((l): FieldSpec => ({
    name: l.column,
    label: `Most ${l.label}`,
    type: 'text',
    optional: true,
    help: 'Leave empty for no limit.',
  })),
  {
    name: 'copyMemoryMb',
    label: 'Memory per container (MB)',
    type: 'text',
    optional: true,
    help: 'Each new project and add-on starts with this limit. Default 512.',
  },
  {
    name: 'copyCpus',
    label: 'CPUs per container',
    type: 'text',
    optional: true,
    help: 'Each new project starts with this limit. Default 1.',
  },
]

type PackageInput = {
  packageId?: string
  resellerId?: string | null
  name: string
  description?: string | null
  maxProjects?: number | null
  maxCopies?: number | null
  maxPreviews?: number | null
  maxAddons?: number | null
  maxMemoryMb?: number | null
  maxCpus?: number | null
  copyMemoryMb?: number
  copyCpus?: number
}

export type PackageView = {
  packageId: string
  resellerId: string | null
  name: string
  copyMemoryMb: number
  copyCpus: number
  [column: string]: string | number | null
}

function presentPackage(p: Package): PackageView {
  const out: PackageView = {
    packageId: p.id,
    resellerId: p.resellerId ?? null,
    name: p.name,
    copyMemoryMb: p.copyMemoryMb,
    copyCpus: Number(p.copyCpus),
  }
  for (const l of LIMITS) out[String(l.column)] = p[l.column] === null ? null : Number(p[l.column])
  return out
}

defineOperation({
  name: 'package.set',
  version: 1,
  title: 'Create or change a hosting package',
  description:
    "Sets the limits a hosting customer's projects and add-ons share: projects, production copies, live previews, add-ons, memory and CPUs. Empty means no limit. Memory and CPUs count every running container (copies, workers, previews) at its limit, plus add-ons' memory.",
  scope: 'customers:write',
  minRole: 'admin',
  risk: 'medium',
  input: vine.create({
    packageId: vine.string().uuid().optional(),
    // M17 part 3: a reseller's own package (only when creating; resellers always get theirs).
    resellerId: vine.string().uuid().nullable().optional(),
    name: vine.string().trim().minLength(1).maxLength(80),
    description: vine.string().trim().maxLength(300).nullable().optional(),
    maxProjects: limit(),
    maxCopies: limit(),
    maxPreviews: limit(),
    maxAddons: limit(),
    maxMemoryMb: limit(),
    maxCpus: vine.number().min(0).max(10_000).decimal([0, 2]).nullable().optional(),
    copyMemoryMb: vine
      .number()
      .withoutDecimals()
      .min(64)
      .max(1024 * 1024)
      .optional(),
    copyCpus: vine.number().min(0.05).max(512).decimal([0, 2]).optional(),
  }),
  fields: packageFields,
  idempotent: true,
  maxAttempts: 1,
  async run(input: PackageInput) {
    const pkg = input.packageId ? await Package.find(input.packageId) : new Package()
    if (!pkg) throw new Error('Package not found')
    const owner = pkg.$isPersisted ? (pkg.resellerId ?? null) : (input.resellerId ?? null)
    if (input.resellerId !== undefined && (input.resellerId ?? null) !== owner) {
      throw new Error('A package cannot move to another owner')
    }
    if (owner && !(await Reseller.find(owner))) throw new Error('Reseller not found')
    pkg.resellerId = owner
    // Names are unique per owner: the provider and each reseller.
    const clash = await Package.query()
      .where('name', input.name)
      .if(
        owner,
        (q) => q.where('reseller_id', owner!),
        (q) => q.whereNull('reseller_id')
      )
      .if(pkg.id, (q) => q.whereNot('id', pkg.id))
      .first()
    if (clash) throw new Error(`A package named "${input.name}" already exists`)
    pkg.merge({
      name: input.name,
      description: input.description ?? null,
      maxProjects: input.maxProjects ?? null,
      maxCopies: input.maxCopies ?? null,
      maxPreviews: input.maxPreviews ?? null,
      maxAddons: input.maxAddons ?? null,
      maxMemoryMb: input.maxMemoryMb ?? null,
      maxCpus: input.maxCpus ?? null,
      copyMemoryMb: input.copyMemoryMb ?? pkg.copyMemoryMb ?? 512,
      copyCpus: input.copyCpus ?? pkg.copyCpus ?? 1,
    })
    await pkg.save()
    // Customers already over a lowered limit keep running but cannot grow.
    const over: string[] = []
    for (const c of await Customer.query().where('package_id', pkg.id)) {
      if (overLimits(pkg, await usageOf(c, pkg)).length) over.push(c.name)
    }
    return { ...presentPackage(pkg), customersOverLimits: over }
  },
})

defineOperation({
  name: 'package.remove',
  version: 1,
  title: 'Remove a hosting package',
  description: 'Deletes a package. Refused while any customer uses it.',
  scope: 'customers:write',
  minRole: 'admin',
  risk: 'medium',
  input: vine.create({ packageId: vine.string().uuid() }),
  fields: [{ name: 'packageId', label: 'Package id', type: 'text' }],
  idempotent: true,
  maxAttempts: 1,
  async run(input: { packageId: string }) {
    const pkg = await Package.find(input.packageId)
    if (!pkg) return { removed: false }
    const used = await Customer.query().where('package_id', pkg.id).first()
    if (used) throw new Error(`${used.name} uses this package; move it to another first`)
    const pool = await Reseller.query().where('package_id', pkg.id).first()
    if (pool) throw new Error(`Reseller ${pool.name} uses this package as its pool`)
    await pkg.delete()
    return { removed: true }
  },
})

defineOperation({
  name: 'customer.set',
  version: 1,
  title: 'Create or change a hosting customer',
  description:
    'Creates a hosting customer on a package, or changes its name, package, contact or billing reference (externalRef, e.g. the WHMCS service id, unique). Moving to a smaller package is allowed; the result lists limits the customer is over, and it cannot grow until it is back under.',
  scope: 'customers:write',
  minRole: 'admin',
  risk: 'medium',
  input: vine.create({
    customerId: vine.string().uuid().optional(),
    name: vine.string().trim().minLength(1).maxLength(120),
    packageId: vine.string().uuid(),
    // M17 part 3: the reseller it belongs to (null = the provider's own).
    resellerId: vine.string().uuid().nullable().optional(),
    email: vine.string().trim().email().maxLength(254).nullable().optional(),
    externalRef: vine
      .string()
      .trim()
      .maxLength(120)
      .regex(/^[A-Za-z0-9._:-]+$/)
      .nullable()
      .optional(),
    notes: vine.string().trim().maxLength(1000).nullable().optional(),
  }),
  fields: [
    { name: 'name', label: 'Name', type: 'text', help: 'e.g. Acme Ltd' },
    { name: 'packageId', label: 'Package id', type: 'text' },
    { name: 'email', label: 'Contact email', type: 'text', optional: true },
    {
      name: 'externalRef',
      label: 'Billing reference',
      type: 'text',
      optional: true,
      help: 'The id your billing system uses, e.g. a WHMCS service id.',
    },
    { name: 'notes', label: 'Notes', type: 'text', optional: true },
  ],
  idempotent: true,
  maxAttempts: 1,
  async run(input: {
    customerId?: string
    name: string
    packageId: string
    email?: string | null
    externalRef?: string | null
    notes?: string | null
    resellerId?: string | null
  }) {
    const customer = input.customerId ? await Customer.find(input.customerId) : new Customer()
    if (!customer) throw new Error('Customer not found')
    const pkg = await Package.find(input.packageId)
    if (!pkg) throw new Error('Package not found')
    const was = customer.$isPersisted ? (customer.resellerId ?? null) : null
    const owner = input.resellerId === undefined ? was : input.resellerId
    if ((pkg.resellerId ?? null) !== owner) {
      throw new Error(
        owner ? "Pick one of the reseller's packages" : "Pick one of the provider's packages"
      )
    }
    if (input.externalRef) {
      // Billing references are unique per owner, so resellers cannot probe each other's.
      const clash = await Customer.query()
        .where('external_ref', input.externalRef)
        .if(
          owner,
          (q) => q.where('reseller_id', owner!),
          (q) => q.whereNull('reseller_id')
        )
        .if(customer.id, (q) => q.whereNot('id', customer.id))
        .first()
      if (clash) throw new Error(`Billing reference ${input.externalRef} is used by ${clash.name}`)
    }
    customer.merge({
      name: input.name,
      packageId: pkg.id,
      email: input.email ?? null,
      externalRef: input.externalRef ?? null,
      notes: input.notes ?? null,
      resellerId: owner,
    })
    // A new customer, or one moving to a reseller, must fit the reseller's pool.
    if (owner && (!customer.$isPersisted || owner !== was)) {
      await assertPoolRoom(owner, customer.$isPersisted ? await usageOf(customer, pkg) : {})
    }
    if (!customer.status) customer.status = 'active'
    await customer.save()
    const usage = await usageOf(customer, pkg)
    return {
      customerId: customer.id,
      name: customer.name,
      package: pkg.name,
      status: customer.status,
      usage,
      overLimits: overLimits(pkg, usage).map((o) => o.text),
    }
  },
})

defineOperation({
  name: 'customer.remove',
  version: 1,
  title: 'Remove a hosting customer',
  description:
    'Deletes a customer record. Refused while it has projects or add-ons: delete or move them first.',
  scope: 'customers:write',
  minRole: 'admin',
  risk: 'high',
  input: vine.create({ customerId: vine.string().uuid() }),
  fields: [{ name: 'customerId', label: 'Customer id', type: 'text' }],
  idempotent: true,
  maxAttempts: 1,
  async run(input: { customerId: string }) {
    const customer = await Customer.find(input.customerId)
    if (!customer) return { removed: false }
    const [projects, addons] = await Promise.all([
      db.from('projects').where('customer_id', customer.id).count('* as n').first(),
      db.from('addons').where('customer_id', customer.id).count('* as n').first(),
    ])
    const people = await db.from('users').where('customer_id', customer.id).count('* as n').first()
    if (Number(people?.n)) {
      throw new Error(
        `${customer.name} still has ${Number(people?.n)} portal accounts; disable them instead`
      )
    }
    if (Number(projects?.n) || Number(addons?.n)) {
      throw new Error(
        `${customer.name} still has ${Number(projects?.n)} projects and ${Number(addons?.n)} add-ons`
      )
    }
    await db.from('invites').where('customer_id', customer.id).delete()
    await customer.delete()
    return { removed: true }
  },
})

defineOperation({
  name: 'customer.suspend',
  version: 1,
  title: 'Suspend a hosting customer',
  description:
    'Stops every container of the customer\'s projects (copies, workers, previews) and shows visitors a "suspended" page. Builds, deploys, wakes and cron jobs are refused until it is unsuspended. Records, data and add-ons are kept.',
  scope: 'customers:write',
  minRole: 'admin',
  risk: 'high',
  input: vine.create({
    customerId: vine.string().uuid(),
    reason: vine.string().trim().minLength(1).maxLength(300),
  }),
  fields: [
    { name: 'customerId', label: 'Customer id', type: 'text' },
    { name: 'reason', label: 'Reason', type: 'text', help: 'e.g. Invoice overdue' },
  ],
  idempotent: true,
  maxAttempts: 1,
  timeoutMs: 30 * 60_000,
  async run(input: { customerId: string; reason: string }, ctx) {
    const customer = await Customer.find(input.customerId)
    if (!customer) throw new Error('Customer not found')
    // Suspended on its own now: unsuspending its reseller will not bring it back.
    customer.suspendedWithReseller = false
    return suspendCustomer(customer, input.reason, ctx.operationId)
  },
})

defineOperation({
  name: 'customer.unsuspend',
  version: 1,
  title: 'Unsuspend a hosting customer',
  description:
    "Starts the customer's deployments again (each passes its health check before traffic returns) and lets it build and deploy.",
  scope: 'customers:write',
  minRole: 'admin',
  risk: 'medium',
  input: vine.create({ customerId: vine.string().uuid() }),
  fields: [{ name: 'customerId', label: 'Customer id', type: 'text' }],
  idempotent: true,
  maxAttempts: 1,
  timeoutMs: 60 * 60_000,
  async run(input: { customerId: string }, ctx) {
    const customer = await Customer.find(input.customerId)
    if (!customer) throw new Error('Customer not found')
    if (customer.resellerId) {
      const reseller = await Reseller.find(customer.resellerId)
      if (reseller?.status === 'suspended') throw new Error(`Unsuspend ${reseller.name} first`)
    }
    customer.suspendedWithReseller = false
    return unsuspendCustomer(customer, ctx.operationId)
  },
})

defineOperation({
  name: 'project.customer.set',
  version: 1,
  title: "Set a project's hosting customer",
  description:
    "Files a project under a hosting customer (it must fit the customer's package), or takes it out with customerId null. A customer's project always gets a memory and CPU limit. Linked add-ons must belong to the same customer.",
  scope: 'customers:write',
  minRole: 'admin',
  risk: 'medium',
  input: vine.create({
    projectId: vine.string().uuid(),
    customerId: vine.string().uuid().nullable(),
  }),
  fields: [
    { name: 'projectId', label: 'Project id', type: 'text' },
    { name: 'customerId', label: 'Customer id (empty for none)', type: 'text', optional: true },
  ],
  idempotent: true,
  maxAttempts: 1,
  async run(input: { projectId: string; customerId: string | null }) {
    const project = await Project.find(input.projectId)
    if (!project) throw new Error('Project not found')
    const target = input.customerId ?? null
    if (project.customerId === target) return { projectId: project.id, customerId: target }
    const linked = await db
      .from('addon_links')
      .join('addons', 'addons.id', 'addon_links.addon_id')
      .where('addon_links.project_id', project.id)
      .select('addons.name', 'addons.customer_id')
    const foreign = linked.filter((a) => (a.customer_id ?? null) !== target)
    if (foreign.length) {
      throw new Error(
        `Unlink add-ons of another owner first: ${foreign.map((a) => a.name).join(', ')}`
      )
    }
    if (project.customerId) {
      const was = await Customer.find(project.customerId)
      if (was) assertCustomerActive(was)
    }
    if (target) {
      const customer = await Customer.find(target)
      if (!customer) throw new Error('Customer not found')
      const pkg = await Package.findOrFail(customer.packageId)
      project.memoryMb ??= pkg.copyMemoryMb
      project.cpus ??= Number(pkg.copyCpus)
      await assertRoom(customer.id, await projectUsage(project, pkg))
    }
    project.customerId = target
    await project.save()
    return {
      projectId: project.id,
      customerId: target,
      memoryMb: project.memoryMb,
      cpus: project.cpus,
    }
  },
})

/** Customers with their package and usage, for the UI, API and MCP. */
export async function listCustomers(scope: { resellerId?: string } = {}) {
  const only = scope.resellerId
  const packages = await Package.query()
    .if(only, (q) => q.where('reseller_id', only!))
    .orderBy('name')
  const all = only ? packages : await Package.query()
  const byId = new Map(all.map((p) => [p.id, p]))
  const resellerRows = await Reseller.query()
  const resellers = new Map(resellerRows.map((r) => [r.id, r.name]))
  const out = []
  const rows = await Customer.query()
    .if(only, (q) => q.where('reseller_id', only!))
    .orderBy('name')
  for (const c of rows) {
    const pkg = byId.get(c.packageId)!
    const usage = await usageOf(c, pkg)
    out.push({
      id: c.id,
      name: c.name,
      email: c.email,
      externalRef: c.externalRef,
      notes: c.notes,
      status: c.status,
      suspendedAt: c.suspendedAt?.toISO() ?? null,
      suspendReason: c.suspendReason,
      isolation: c.isolation,
      packageId: pkg.id,
      package: pkg.name,
      resellerId: c.resellerId ?? null,
      reseller: c.resellerId ? (resellers.get(c.resellerId) ?? null) : null,
      usage,
      overLimits: overLimits(pkg, usage).map((o) => o.text),
    })
  }
  return { packages: packages.map(presentPackage), customers: out }
}

defineOperation({
  name: 'customer.list',
  version: 1,
  title: 'List hosting customers',
  description:
    'Lists packages and customers with their status, billing reference and what they use against their package.',
  scope: 'customers:read',
  minRole: 'admin',
  risk: 'low',
  input: vine.create({}),
  fields: [],
  idempotent: true,
  async run() {
    return listCustomers()
  },
})

defineOperation({
  name: 'customer.isolation.set',
  version: 1,
  title: "Change how a customer's projects are kept apart",
  description:
    "native: each project runs as its own Linux user, all in the customer's resource slice (no Docker needed). container: every project builds and runs in Docker, on a private network only the customer's containers and add-ons share, in the same slice; the servers need Docker. Takes effect on each project's next build and deploy. Not while the customer has add-ons: they would be left on the other network.",
  scope: 'customers:write',
  minRole: 'admin',
  risk: 'medium',
  input: vine.create({
    customerId: vine.string().uuid(),
    isolation: vine.enum(CUSTOMER_ISOLATIONS),
  }),
  fields: [
    { name: 'customerId', label: 'Customer id', type: 'text' },
    {
      name: 'isolation',
      label: 'Isolation',
      type: 'select',
      options: [...CUSTOMER_ISOLATIONS],
      help: 'native: Linux users and limits, no Docker. container: Docker with a private network.',
    },
  ],
  idempotent: true,
  maxAttempts: 1,
  async run(input: { customerId: string; isolation: CustomerIsolation }) {
    const customer = await Customer.find(input.customerId)
    if (!customer) throw new Error('Customer not found')
    if (customer.isolation === input.isolation) {
      return { customerId: customer.id, isolation: customer.isolation, changed: false }
    }
    const addons = await db.from('addons').where('customer_id', customer.id).count('* as n').first()
    if (Number(addons?.n ?? 0) > 0) {
      throw new Error(
        `${customer.name} has add-ons. Remove them first, or keep this setting: an add-on cannot move to the other network.`
      )
    }
    customer.isolation = input.isolation
    await customer.save()
    // Servers that would need Docker for the customer's projects.
    const projects = await Project.query().where('customer_id', customer.id)
    const serverIds = [...new Set(projects.map((p) => p.serverId))]
    const servers = serverIds.length ? await Server.query().whereIn('id', serverIds) : []
    const withoutDocker =
      input.isolation === 'container'
        ? servers
            .filter((x) => {
              try {
                return JSON.parse(x.facts ?? '{}').docker !== true
              } catch {
                return true
              }
            })
            .map((x) => x.name)
        : []
    return {
      customerId: customer.id,
      isolation: customer.isolation,
      changed: true,
      projects: projects.length,
      ...(withoutDocker.length ? { serversWithoutDocker: withoutDocker } : {}),
      next: 'Build and deploy each project to apply it.',
    }
  },
})
