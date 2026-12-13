import { isSource } from '#services/security_findings'

/**
 * Edge protection (M15 part 2): request filtering and rate limits per
 * domain, written into Caddy by the agent. Plain Caddy, no plugins.
 */

export interface Protection {
  allowIps: string[]
  denyIps: string[]
  blockPaths: string[]
  maxBodyMb: number
  securityHeaders: boolean
  rateLimit: number
  banMinutes: number
}

export const EMPTY_PROTECTION: Protection = {
  allowIps: [],
  denyIps: [],
  blockPaths: [],
  maxBodyMb: 0,
  securityHeaders: false,
  rateLimit: 0,
  banMinutes: 10,
}

/** Paths that bots probe on every site. Opt in: some apps use them. */
export const COMMON_PROBES = [
  '/.env',
  '/.env.*',
  '/.git/*',
  '/.svn/*',
  '/.hg/*',
  '/.DS_Store',
  '/.htaccess',
  '/.htpasswd',
  '/server-status',
  '/phpinfo.php',
]

const PATH = /^\/[A-Za-z0-9._~\-/*]{0,200}$/

/** Problems with a protection, or null. Mirrors the agent's own checks. */
export function protectionError(p: Protection): string | null {
  if (p.allowIps.length > 200 || p.denyIps.length > 200) return 'At most 200 addresses per list'
  for (const ip of [...p.allowIps, ...p.denyIps]) {
    if (ip === 'any' || !isSource(ip)) return `"${ip}" is not an IP address or CIDR block`
  }
  if (p.blockPaths.length > 50) return 'At most 50 blocked paths'
  for (const path of p.blockPaths) {
    if (!PATH.test(path)) {
      return `Blocked path "${path}" must start with / and use only letters, digits, . _ ~ - / and *`
    }
  }
  if (p.rateLimit > 0 && (p.banMinutes < 1 || p.banMinutes > 1440)) {
    return 'Block time must be 1 to 1440 minutes'
  }
  return null
}

export const isActive = (p: Protection) =>
  p.allowIps.length > 0 ||
  p.denyIps.length > 0 ||
  p.blockPaths.length > 0 ||
  p.maxBodyMb > 0 ||
  p.securityHeaders ||
  p.rateLimit > 0

export function parseProtection(raw: string | null): Protection {
  if (!raw) return { ...EMPTY_PROTECTION }
  return { ...EMPTY_PROTECTION, ...(JSON.parse(raw) as Partial<Protection>) }
}

/** The agent's wire format, or undefined when nothing is on. */
export function toAgent(p: Protection) {
  if (!isActive(p)) return undefined
  return {
    ...(p.allowIps.length ? { allowIps: p.allowIps } : {}),
    ...(p.denyIps.length ? { denyIps: p.denyIps } : {}),
    ...(p.blockPaths.length ? { blockPaths: p.blockPaths } : {}),
    ...(p.maxBodyMb ? { maxBodyMb: p.maxBodyMb } : {}),
    ...(p.securityHeaders ? { securityHeaders: true } : {}),
    ...(p.rateLimit ? { rateLimit: p.rateLimit, banMinutes: p.banMinutes } : {}),
  }
}
