import { promises as dns } from 'node:dns'
import { randomBytes } from 'node:crypto'
import { DateTime } from 'luxon'
import db from '@adonisjs/lucid/services/db'
import DomainClaim from '#models/domain_claim'
import { isPrivateAddress } from '#services/safe_http'

/**
 * Domains for resellers (M17 part 3). A reseller may route a hostname only
 * after proving it controls the domain with a DNS TXT record, so it cannot
 * take over a name that points at the server for someone else. A verified
 * claim on example.com covers example.com and every name under it.
 */

/** DNS lookups, replaceable in tests. */
export const resolver = {
  txt: (name: string) => dns.resolveTxt(name),
  lookup: (host: string) => dns.lookup(host, { all: true }),
}

export const newToken = () => randomBytes(24).toString('base64url')

/** True when one of the reseller's verified claims covers the hostname. */
export async function claimCovers(resellerId: string, hostname: string) {
  const host = hostname.toLowerCase()
  const claims = await DomainClaim.query()
    .where('reseller_id', resellerId)
    .whereNotNull('verified_at')
  return claims.some((c) => host === c.hostname || host.endsWith(`.${c.hostname}`))
}

/** Look for the TXT record now. Records the outcome on the claim. */
export async function verifyClaim(claim: DomainClaim) {
  const { name, value } = claim.record
  let found = false
  let error: string | null = null
  try {
    const records = await resolver.txt(name)
    found = records.some((parts) => parts.join('') === value)
    if (!found) error = `The TXT record at ${name} does not have the expected value yet`
  } catch {
    error = `No TXT record found at ${name} yet`
  }
  claim.merge({
    checkedAt: DateTime.now(),
    lastError: error,
    verifiedAt: found ? (claim.verifiedAt ?? DateTime.now()) : null,
  })
  await claim.save()
  return { verified: found, error }
}

/**
 * A reseller's repository must be on a public host: builds clone it from the
 * provider's server, which may reach private networks the reseller must not.
 */
export async function assertPublicRepo(repoUrl: string) {
  let host: string
  try {
    host = new URL(repoUrl).hostname.replace(/^\[|\]$/g, '')
  } catch {
    throw new Error('The repository URL is not valid')
  }
  let addresses: { address: string }[]
  try {
    addresses = await resolver.lookup(host)
  } catch {
    throw new Error(`The repository host ${host} could not be found`)
  }
  if (!addresses.length || addresses.some((a) => isPrivateAddress(a.address))) {
    throw new Error('The repository must be on a public host')
  }
}

/** Servers the provider assigned to a reseller. */
export async function resellerServerIds(resellerId: string) {
  const rows = await db
    .from('reseller_servers')
    .where('reseller_id', resellerId)
    .select('server_id')
  return rows.map((r) => r.server_id as string)
}
