import vine from '@vinejs/vine'
import { DateTime } from 'luxon'
import Customer from '#models/customer'
import Invite from '#models/invite'
import Package from '#models/package'
import Reseller from '#models/reseller'
import User from '#models/user'
import { defineOperation } from '#app/operations/registry'
import { CUSTOMER_ROLE, RESELLER_ROLE } from '#app/access'
import { overLimits, resellerUsage, usageOf } from '#services/customer_limits'
import {
  suspendCustomer,
  suspendReseller,
  unsuspendCustomer,
  unsuspendReseller,
} from '#services/customers'
import {
  REF_PATTERN,
  getAccount,
  peopleOf,
  personOf,
  unusablePassword,
  findAccount,
  type Account,
  type AccountKind,
} from '#services/billing'
import { emit } from '#services/alerts'

/**
 * Billing system operations (M17 part 4). WHMCS (plugins/whmcs) calls these
 * with an admin API token (scope customers:write). Accounts are named by the
 * billing system's own reference, so it never has to store panel ids.
 * Termination keeps all data: staff delete projects and add-ons by hand.
 */

const ref = () => vine.string().trim().minLength(1).maxLength(120).regex(REF_PATTERN)
const refField = {
  name: 'ref',
  label: 'Billing reference',
  type: 'text' as const,
  help: 'e.g. whmcs:42',
}
const passwordRule = () => vine.string().minLength(12).maxLength(128)

async function view(account: Account) {
  const person = await personOf(account)
  const pkg = account.record.packageId ? await Package.find(account.record.packageId) : null
  const usage =
    account.kind === 'customer'
      ? await usageOf(account.record, pkg ?? undefined)
      : await resellerUsage(account.record)
  return {
    kind: account.kind,
    id: account.record.id,
    name: account.record.name,
    status: account.record.status,
    package: pkg?.name ?? null,
    person: person?.email ?? null,
    usage,
    overLimits: pkg ? overLimits(pkg, usage).map((o) => o.text) : [],
  }
}

defineOperation({
  name: 'billing.account.set',
  version: 1,
  title: 'Create or change a billing account',
  description:
    "Creates or updates the customer (or reseller) with this billing reference on the named package, with one person who signs in by email. A new person gets the password given, or none until they use a sign-in link. Changing the package is how upgrades and downgrades arrive. Only the provider's own packages.",
  scope: 'customers:write',
  minRole: 'admin',
  risk: 'medium',
  input: vine.create({
    ref: ref(),
    kind: vine.enum(['customer', 'reseller'] as const).optional(),
    package: vine.string().trim().minLength(1).maxLength(120),
    name: vine.string().trim().minLength(1).maxLength(120),
    email: vine.string().trim().toLowerCase().email().maxLength(254),
    password: passwordRule().optional(),
  }),
  fields: [
    refField,
    {
      name: 'kind',
      label: 'Account type',
      type: 'select',
      options: ['customer', 'reseller'],
      optional: true,
    },
    { name: 'package', label: 'Package name', type: 'text', help: 'e.g. Starter' },
    { name: 'name', label: 'Name', type: 'text' },
    { name: 'email', label: 'Email of the person who signs in', type: 'text' },
    {
      name: 'password',
      label: 'Password',
      type: 'text',
      optional: true,
      sensitive: true,
      help: 'At least 12 characters. Leave empty to sign in only by link.',
    },
  ],
  idempotent: true,
  maxAttempts: 1,
  async run(input: {
    ref: string
    kind?: AccountKind
    package: string
    name: string
    email: string
    password?: string
  }) {
    const kind = input.kind ?? 'customer'
    const pkg = await Package.query().where('name', input.package).whereNull('reseller_id').first()
    if (!pkg) throw new Error(`No package is named ${input.package}`)
    let account = await findAccount(input.ref)
    if (account && account.kind !== kind) {
      throw new Error(`${input.ref} is a ${account.kind}, not a ${kind}`)
    }
    if (account?.record.status === 'terminated') {
      throw new Error(`${input.ref} was terminated; use a new reference`)
    }
    const created = !account
    const before = account ? await personOf(account) : null

    // The person's email must not sign in to anything else.
    const clash = await User.query().where('email', input.email).first()
    if (clash && clash.id !== before?.id) {
      throw new Error(`${input.email} already signs in to another account`)
    }

    if (kind === 'customer') {
      const customer = (account?.record as Customer | undefined) ?? new Customer()
      customer.merge({
        name: input.name,
        email: input.email,
        packageId: pkg.id,
        externalRef: input.ref,
        resellerId: null,
      })
      if (!customer.status) customer.status = 'active'
      await customer.save()
      account = { kind, record: customer }
    } else {
      const reseller = (account?.record as Reseller | undefined) ?? new Reseller()
      reseller.merge({
        name: input.name,
        email: input.email,
        packageId: pkg.id,
        externalRef: input.ref,
      })
      if (!reseller.status) reseller.status = 'active'
      await reseller.save()
      account = { kind, record: reseller }
    }

    if (before) {
      before.merge({ email: input.email, fullName: input.name })
      if (input.password) before.password = input.password
      await before.save()
    } else {
      await User.create({
        fullName: input.name,
        email: input.email,
        password: input.password ?? unusablePassword(),
        role: kind === 'customer' ? CUSTOMER_ROLE : RESELLER_ROLE,
        customerId: kind === 'customer' ? account.record.id : null,
        resellerId: kind === 'reseller' ? account.record.id : null,
      })
    }
    return { created, ...(await view(account)) }
  },
})

defineOperation({
  name: 'billing.account.get',
  version: 1,
  title: 'Show a billing account',
  description: 'Status, package, usage and person of the account with this billing reference.',
  scope: 'customers:read',
  minRole: 'admin',
  risk: 'low',
  input: vine.create({ ref: ref() }),
  fields: [refField],
  idempotent: true,
  async run(input: { ref: string }) {
    return view(await getAccount(input.ref))
  },
})

defineOperation({
  name: 'billing.account.suspend',
  version: 1,
  title: 'Suspend a billing account',
  description:
    "Suspends the account's sites (a reseller: all its customers too). Records and data stay.",
  scope: 'customers:write',
  minRole: 'admin',
  risk: 'high',
  input: vine.create({ ref: ref(), reason: vine.string().trim().minLength(1).maxLength(200) }),
  fields: [refField, { name: 'reason', label: 'Reason', type: 'text', help: 'e.g. Overdue' }],
  idempotent: true,
  maxAttempts: 1,
  async run(input: { ref: string; reason: string }, ctx) {
    const account = await getAccount(input.ref)
    if (account.record.status === 'terminated') throw new Error(`${input.ref} was terminated`)
    return account.kind === 'customer'
      ? suspendCustomer(account.record, input.reason, ctx.operationId)
      : suspendReseller(account.record, input.reason, ctx.operationId)
  },
})

defineOperation({
  name: 'billing.account.unsuspend',
  version: 1,
  title: 'Unsuspend a billing account',
  description: 'Starts the sites of a suspended account again.',
  scope: 'customers:write',
  minRole: 'admin',
  risk: 'medium',
  input: vine.create({ ref: ref() }),
  fields: [refField],
  idempotent: true,
  maxAttempts: 1,
  async run(input: { ref: string }, ctx) {
    const account = await getAccount(input.ref)
    if (account.record.status === 'terminated') {
      throw new Error(`${input.ref} was terminated; staff can bring it back in the panel`)
    }
    return account.kind === 'customer'
      ? unsuspendCustomer(account.record, ctx.operationId)
      : unsuspendReseller(account.record, ctx.operationId)
  },
})

defineOperation({
  name: 'billing.account.terminate',
  version: 1,
  title: 'Terminate a billing account',
  description:
    "Suspends the account's sites, turns off its people and cancels their invites, and marks it terminated. Projects, add-ons and their data are kept for staff to delete in the panel, so a billing mistake can be undone.",
  scope: 'customers:write',
  minRole: 'admin',
  risk: 'high',
  input: vine.create({ ref: ref() }),
  fields: [refField],
  idempotent: true,
  maxAttempts: 1,
  async run(input: { ref: string }, ctx) {
    const account = await getAccount(input.ref)
    if (account.record.status === 'terminated') return { status: 'terminated', already: true }
    const reason = 'Terminated in billing'
    const errors: string[] = []
    if (account.record.status !== 'suspended') {
      const out =
        account.kind === 'customer'
          ? await suspendCustomer(account.record, reason, ctx.operationId)
          : await suspendReseller(account.record, reason, ctx.operationId)
      errors.push(...out.errors)
    }
    const people = await peopleOf(account)
    for (const p of people.filter((x) => !x.disabledAt)) {
      p.disabledAt = DateTime.now()
      await p.save()
    }
    await Invite.query()
      .where(account.kind === 'customer' ? 'customer_id' : 'reseller_id', account.record.id)
      .whereNull('accepted_at')
      .delete()
    account.record.merge({ status: 'terminated', suspendReason: reason })
    await account.record.save()
    await emit(
      account.kind === 'customer' ? 'customer.suspended' : 'reseller.suspended',
      `${account.kind}:${account.record.id}`,
      null,
      `${account.record.name} was terminated in billing`
    )
    return { status: 'terminated', peopleTurnedOff: people.length, errors }
  },
})

defineOperation({
  name: 'billing.account.password',
  version: 1,
  title: "Set a billing account's password",
  description: "Sets the password of the account's person (WHMCS: Change Password).",
  scope: 'customers:write',
  minRole: 'admin',
  risk: 'medium',
  input: vine.create({ ref: ref(), password: passwordRule() }),
  fields: [refField, { name: 'password', label: 'Password', type: 'text', sensitive: true }],
  idempotent: true,
  maxAttempts: 1,
  async run(input: { ref: string; password: string }) {
    const account = await getAccount(input.ref)
    if (account.record.status === 'terminated') throw new Error(`${input.ref} was terminated`)
    const person = await personOf(account)
    if (!person) throw new Error('This account has no person who signs in')
    person.password = input.password
    await person.save()
    return { person: person.email }
  },
})
