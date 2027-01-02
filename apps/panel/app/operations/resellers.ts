import vine from '@vinejs/vine'
import db from '@adonisjs/lucid/services/db'
import Package from '#models/package'
import Reseller from '#models/reseller'
import DomainClaim from '#models/domain_claim'
import Server from '#models/server'
import { defineOperation } from '#app/operations/registry'
import { overLimits, resellerUsage } from '#services/customer_limits'
import { suspendReseller, unsuspendReseller } from '#services/customers'
import {
  COLOR_PATTERN,
  DEFAULT_BRAND,
  panelBrand,
  parseLogo,
  type PanelBrand,
} from '#services/brand'
import { settings } from '#services/settings'
import { newToken, verifyClaim } from '#services/domain_claims'
import { HOSTNAME, normalizeHostname } from '#services/edge'

/**
 * Resellers and white-label (M17 part 3). The provider's admins manage
 * resellers; a reseller's people manage its customers and packages within
 * the pool, and its brand (see reseller_access.ts for what they may send).
 */

const brandFields = {
  brandName: vine.string().trim().maxLength(60).nullable().optional(),
  brandColor: vine.string().trim().regex(COLOR_PATTERN).nullable().optional(),
  // A data URL (PNG, JPEG or WebP, at most 64 KB); null removes the logo.
  logo: vine.string().maxLength(90_000).nullable().optional(),
  supportEmail: vine.string().trim().email().maxLength(254).nullable().optional(),
  supportUrl: vine
    .string()
    .trim()
    .maxLength(300)
    .url({ protocols: ['https'], require_protocol: true })
    .nullable()
    .optional(),
}

type BrandInput = {
  brandName?: string | null
  brandColor?: string | null
  logo?: string | null
  supportEmail?: string | null
  supportUrl?: string | null
}

const brandFieldSpecs = [
  { name: 'brandName', label: 'Name shown', type: 'text' as const, optional: true },
  {
    name: 'brandColor',
    label: 'Colour',
    type: 'text' as const,
    optional: true,
    help: 'A hex colour, e.g. #0f766e.',
  },
  { name: 'supportEmail', label: 'Support email', type: 'text' as const, optional: true },
  { name: 'supportUrl', label: 'Support page (https)', type: 'text' as const, optional: true },
]

defineOperation({
  name: 'reseller.set',
  version: 1,
  title: 'Create or change a reseller',
  description:
    "Creates a reseller, or changes its name, contact, billing reference or pool. The pool is one of the provider's packages: all the reseller's customers together must stay within it. Empty pool = no limit.",
  scope: 'customers:write',
  minRole: 'admin',
  risk: 'medium',
  input: vine.create({
    resellerId: vine.string().uuid().optional(),
    name: vine.string().trim().minLength(1).maxLength(120),
    packageId: vine.string().uuid().nullable().optional(),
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
    { name: 'name', label: 'Name', type: 'text', help: 'e.g. Northwind Hosting' },
    {
      name: 'packageId',
      label: 'Pool package id',
      type: 'text',
      optional: true,
      help: "One of your packages; its limits cover all the reseller's customers together.",
    },
    { name: 'email', label: 'Contact email', type: 'text', optional: true },
    { name: 'externalRef', label: 'Billing reference', type: 'text', optional: true },
    { name: 'notes', label: 'Notes', type: 'text', optional: true },
  ],
  idempotent: true,
  maxAttempts: 1,
  async run(input: {
    resellerId?: string
    name: string
    packageId?: string | null
    email?: string | null
    externalRef?: string | null
    notes?: string | null
  }) {
    const reseller = input.resellerId ? await Reseller.find(input.resellerId) : new Reseller()
    if (!reseller) throw new Error('Reseller not found')
    let pool: Package | null = null
    if (input.packageId) {
      pool = await Package.find(input.packageId)
      if (!pool || pool.resellerId)
        throw new Error("The pool must be one of the provider's packages")
    }
    if (input.externalRef) {
      const clash = await Reseller.query()
        .where('external_ref', input.externalRef)
        .if(reseller.id, (q) => q.whereNot('id', reseller.id))
        .first()
      if (clash) throw new Error(`Billing reference ${input.externalRef} is used by ${clash.name}`)
    }
    reseller.merge({
      name: input.name,
      packageId: pool?.id ?? null,
      email: input.email ?? null,
      externalRef: input.externalRef ?? null,
      notes: input.notes ?? null,
    })
    if (!reseller.status) reseller.status = 'active'
    await reseller.save()
    const usage = await resellerUsage(reseller)
    return {
      resellerId: reseller.id,
      name: reseller.name,
      pool: pool?.name ?? null,
      usage,
      overLimits: pool ? overLimits(pool, usage).map((o) => o.text) : [],
    }
  },
})

defineOperation({
  name: 'reseller.remove',
  version: 1,
  title: 'Remove a reseller',
  description:
    'Deletes a reseller. Refused while it has customers, packages or people: remove or move them first.',
  scope: 'customers:write',
  minRole: 'admin',
  risk: 'high',
  input: vine.create({ resellerId: vine.string().uuid() }),
  fields: [{ name: 'resellerId', label: 'Reseller id', type: 'text' }],
  idempotent: true,
  maxAttempts: 1,
  async run(input: { resellerId: string }) {
    const reseller = await Reseller.find(input.resellerId)
    if (!reseller) return { removed: false }
    const count = async (table: string) => {
      const row = await db.from(table).where('reseller_id', reseller.id).count('* as n').first()
      return Number(row?.n ?? 0)
    }
    const [customers, packages, people] = await Promise.all([
      count('customers'),
      count('packages'),
      count('users'),
    ])
    if (customers || packages || people) {
      throw new Error(
        `${reseller.name} still has ${customers} customers, ${packages} packages and ${people} people`
      )
    }
    await db.from('invites').where('reseller_id', reseller.id).delete()
    await db.from('reseller_servers').where('reseller_id', reseller.id).delete()
    await db.from('domain_claims').where('reseller_id', reseller.id).delete()
    await reseller.delete()
    return { removed: true }
  },
})

defineOperation({
  name: 'reseller.suspend',
  version: 1,
  title: 'Suspend a reseller',
  description:
    "Suspends every active customer of the reseller (their sites show the suspended page) and stops the reseller's people from changing anything. Unsuspending brings back only the customers suspended this way.",
  scope: 'customers:write',
  minRole: 'admin',
  risk: 'high',
  input: vine.create({
    resellerId: vine.string().uuid(),
    reason: vine.string().trim().minLength(1).maxLength(300),
  }),
  fields: [
    { name: 'resellerId', label: 'Reseller id', type: 'text' },
    { name: 'reason', label: 'Reason', type: 'text', help: 'e.g. Invoice overdue' },
  ],
  idempotent: true,
  maxAttempts: 1,
  timeoutMs: 60 * 60_000,
  async run(input: { resellerId: string; reason: string }, ctx) {
    const reseller = await Reseller.find(input.resellerId)
    if (!reseller) throw new Error('Reseller not found')
    return suspendReseller(reseller, input.reason, ctx.operationId)
  },
})

defineOperation({
  name: 'reseller.unsuspend',
  version: 1,
  title: 'Unsuspend a reseller',
  description:
    'Lets the reseller work again and unsuspends the customers that were suspended with it. Customers suspended on their own stay suspended.',
  scope: 'customers:write',
  minRole: 'admin',
  risk: 'medium',
  input: vine.create({ resellerId: vine.string().uuid() }),
  fields: [{ name: 'resellerId', label: 'Reseller id', type: 'text' }],
  idempotent: true,
  maxAttempts: 1,
  timeoutMs: 60 * 60_000,
  async run(input: { resellerId: string }, ctx) {
    const reseller = await Reseller.find(input.resellerId)
    if (!reseller) throw new Error('Reseller not found')
    return unsuspendReseller(reseller, ctx.operationId)
  },
})

defineOperation({
  name: 'reseller.brand.set',
  version: 1,
  title: "Set a reseller's brand",
  description:
    "White-label for the reseller's people and its customers' people: the name, colour, logo and support contacts they see. Empty fields fall back to the provider's brand. The logo is a PNG, JPEG or WebP data URL of at most 64 KB; null removes it, leaving it out keeps it.",
  scope: 'customers:write',
  minRole: 'admin',
  risk: 'low',
  // resellerId is required for staff; a reseller's people always get their own.
  input: vine.create({ resellerId: vine.string().uuid().optional(), ...brandFields }),
  fields: [{ name: 'resellerId', label: 'Reseller id', type: 'text' }, ...brandFieldSpecs],
  idempotent: true,
  maxAttempts: 1,
  async run(input: BrandInput & { resellerId?: string }) {
    const reseller = input.resellerId ? await Reseller.find(input.resellerId) : null
    if (!reseller) throw new Error('Reseller not found')
    reseller.merge({
      brandName: input.brandName ?? null,
      brandColor: input.brandColor ?? null,
      supportEmail: input.supportEmail ?? null,
      supportUrl: input.supportUrl ?? null,
    })
    if (input.logo === null) reseller.merge({ brandLogo: null, brandLogoType: null })
    if (input.logo) {
      const logo = parseLogo(input.logo)
      reseller.merge({ brandLogo: logo.base64, brandLogoType: logo.type })
    }
    await reseller.save()
    return {
      resellerId: reseller.id,
      brandName: reseller.brandName,
      brandColor: reseller.brandColor,
      logo: Boolean(reseller.brandLogoType),
      supportEmail: reseller.supportEmail,
      supportUrl: reseller.supportUrl,
    }
  },
})

defineOperation({
  name: 'panel.brand.set',
  version: 1,
  title: "Set the panel's brand",
  description:
    'White-label for everyone: the name, colour, logo and support contacts shown on every page and the sign-in page. Resellers can override it for their own people and customers. The logo is a PNG, JPEG or WebP data URL of at most 64 KB; null removes it, leaving it out keeps it.',
  scope: 'customers:write',
  minRole: 'admin',
  risk: 'low',
  input: vine.create(brandFields),
  fields: brandFieldSpecs,
  idempotent: true,
  maxAttempts: 1,
  async run(input: BrandInput) {
    const now = await panelBrand()
    const brand: PanelBrand = {
      name: input.brandName || DEFAULT_BRAND.name,
      color: input.brandColor ?? null,
      supportEmail: input.supportEmail ?? null,
      supportUrl: input.supportUrl ?? null,
      logoVersion: now.logoVersion,
    }
    if (input.logo === null) {
      await settings.set('brand.logo', null)
      brand.logoVersion = null
    }
    if (input.logo) {
      await settings.set('brand.logo', parseLogo(input.logo))
      brand.logoVersion = Date.now().toString(36)
    }
    await settings.set('brand', brand)
    return { ...brand, logo: Boolean(brand.logoVersion) }
  },
})

/** Resellers with their pool and usage, for the UI, API and MCP. */
export async function listResellers() {
  const out = []
  for (const r of await Reseller.query().orderBy('name')) {
    const pool = r.packageId ? await Package.find(r.packageId) : null
    const usage = await resellerUsage(r)
    const customers = await db.from('customers').where('reseller_id', r.id).count('* as n').first()
    out.push({
      id: r.id,
      name: r.name,
      email: r.email,
      externalRef: r.externalRef,
      status: r.status,
      suspendedAt: r.suspendedAt?.toISO() ?? null,
      suspendReason: r.suspendReason,
      packageId: pool?.id ?? null,
      pool: pool?.name ?? null,
      customers: Number(customers?.n ?? 0),
      usage,
      overLimits: pool ? overLimits(pool, usage).map((o) => o.text) : [],
    })
  }
  return { resellers: out }
}

defineOperation({
  name: 'reseller.list',
  version: 1,
  title: 'List resellers',
  description: 'Lists resellers with their pool, status, number of customers and usage.',
  scope: 'customers:read',
  minRole: 'admin',
  risk: 'low',
  input: vine.create({}),
  fields: [],
  idempotent: true,
  async run() {
    return listResellers()
  },
})

defineOperation({
  name: 'reseller.servers.set',
  version: 1,
  title: "Set a reseller's servers",
  description:
    'The servers a reseller may create projects on. Projects already on a server stay there if it is taken off the list; only new ones are limited.',
  scope: 'customers:write',
  minRole: 'admin',
  risk: 'medium',
  input: vine.create({
    resellerId: vine.string().uuid(),
    serverIds: vine.array(vine.string().uuid()).maxLength(100),
  }),
  fields: [
    { name: 'resellerId', label: 'Reseller id', type: 'text' },
    { name: 'serverIds', label: 'Server ids', type: 'json', help: 'e.g. ["<server id>"]' },
  ],
  idempotent: true,
  maxAttempts: 1,
  async run(input: { resellerId: string; serverIds: string[] }) {
    const reseller = await Reseller.find(input.resellerId)
    if (!reseller) throw new Error('Reseller not found')
    const ids = [...new Set(input.serverIds)]
    const servers = ids.length ? await Server.query().whereIn('id', ids) : []
    if (servers.length !== ids.length) throw new Error('Server not found')
    await db.transaction(async (trx) => {
      await trx.from('reseller_servers').where('reseller_id', reseller.id).delete()
      if (ids.length) {
        await trx
          .table('reseller_servers')
          .multiInsert(ids.map((id) => ({ reseller_id: reseller.id, server_id: id })))
      }
    })
    return { resellerId: reseller.id, servers: servers.map((x) => x.name) }
  },
})

const presentClaim = (c: DomainClaim) => ({
  claimId: c.id,
  hostname: c.hostname,
  verified: c.verifiedAt !== null,
  record: c.record,
  lastError: c.lastError,
})

defineOperation({
  name: 'domain.claim',
  version: 1,
  title: 'Claim a domain for a reseller',
  description:
    "Starts proving that a reseller controls a domain. Returns a TXT record to add at _rootadmin-challenge.<domain>; then run domain.claim.verify. Once verified, the reseller may set that domain and any name under it on its customers' projects.",
  scope: 'customers:write',
  minRole: 'admin',
  risk: 'low',
  input: vine.create({
    // Required for staff; a reseller's people always get their own.
    resellerId: vine.string().uuid().optional(),
    hostname: vine.string().trim().toLowerCase().maxLength(253).regex(HOSTNAME),
  }),
  fields: [
    { name: 'resellerId', label: 'Reseller id', type: 'text' },
    { name: 'hostname', label: 'Domain', type: 'text', help: 'e.g. example.com' },
  ],
  idempotent: true,
  maxAttempts: 1,
  async run(input: { resellerId?: string; hostname: string }) {
    const hostname = normalizeHostname(input.hostname)
    if (!hostname) throw new Error(`"${input.hostname}" is not a valid domain name`)
    const reseller = input.resellerId ? await Reseller.find(input.resellerId) : null
    if (!reseller) throw new Error('Reseller not found')
    const existing = await DomainClaim.query()
      .where('reseller_id', reseller.id)
      .where('hostname', hostname)
      .first()
    const claim =
      existing ??
      (await DomainClaim.create({ resellerId: reseller.id, hostname, token: newToken() }))
    return presentClaim(claim)
  },
})

defineOperation({
  name: 'domain.claim.verify',
  version: 1,
  title: 'Verify a domain claim',
  description:
    'Looks up the TXT record of a domain claim and marks the claim verified if it matches.',
  scope: 'customers:write',
  minRole: 'admin',
  risk: 'low',
  input: vine.create({ claimId: vine.string().uuid() }),
  fields: [{ name: 'claimId', label: 'Claim id', type: 'text' }],
  idempotent: true,
  maxAttempts: 1,
  async run(input: { claimId: string }) {
    const claim = await DomainClaim.find(input.claimId)
    if (!claim) throw new Error('Domain claim not found')
    const out = await verifyClaim(claim)
    if (!out.verified) throw new Error(out.error ?? 'Not verified yet')
    return presentClaim(claim)
  },
})

defineOperation({
  name: 'domain.claim.remove',
  version: 1,
  title: 'Remove a domain claim',
  description:
    'Removes a domain claim. Projects that already use the domain keep it; new ones cannot set it until it is claimed again.',
  scope: 'customers:write',
  minRole: 'admin',
  risk: 'low',
  input: vine.create({ claimId: vine.string().uuid() }),
  fields: [{ name: 'claimId', label: 'Claim id', type: 'text' }],
  idempotent: true,
  maxAttempts: 1,
  async run(input: { claimId: string }) {
    const claim = await DomainClaim.find(input.claimId)
    if (!claim) return { removed: false }
    await claim.delete()
    return { removed: true, hostname: claim.hostname }
  },
})
