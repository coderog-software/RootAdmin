import Package from '#models/package'
import DomainClaim from '#models/domain_claim'
import type Reseller from '#models/reseller'
import { LIMITS, overLimits, resellerUsage } from '#services/customer_limits'

/** A reseller's pool: each limit with what its customers use together (M17 part 3). */
export async function poolView(reseller: Reseller) {
  const pool = reseller.packageId ? await Package.find(reseller.packageId) : null
  const usage = await resellerUsage(reseller)
  return {
    name: pool?.name ?? null,
    rows: LIMITS.map((l) => {
      const raw = pool ? pool[l.column] : null
      const max = raw === null || raw === undefined ? null : Number(raw)
      return { key: l.key, label: l.label, used: usage[l.key], max }
    }),
    overLimits: pool ? overLimits(pool, usage).map((o) => o.text) : [],
  }
}

/** The brand form's current values (the logo itself is served from its own route). */
export function brandView(reseller: Reseller) {
  return {
    brandName: reseller.brandName,
    brandColor: reseller.brandColor,
    supportEmail: reseller.supportEmail,
    supportUrl: reseller.supportUrl,
    logoUrl: reseller.brandLogoType
      ? `/brand/logo/${reseller.id}?v=${reseller.updatedAt?.toMillis().toString(36) ?? '0'}`
      : null,
  }
}

/** A reseller's domain claims, with the TXT record each one needs. */
export async function claimsOf(resellerId: string) {
  const claims = await DomainClaim.query().where('reseller_id', resellerId).orderBy('hostname')
  return claims.map((c) => ({
    id: c.id,
    hostname: c.hostname,
    verified: c.verifiedAt !== null,
    record: c.record,
    lastError: c.lastError,
    checkedAt: c.checkedAt?.toISO() ?? null,
  }))
}
