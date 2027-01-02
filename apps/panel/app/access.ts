/**
 * Roles and API scopes. Kept in one place so UI, API and MCP (M5) share them.
 */
export const roles = ['owner', 'admin', 'member', 'viewer'] as const
export type Role = (typeof roles)[number]

/**
 * A hosting customer's person (M17). Not a staff role: hasRole() is false for
 * it everywhere, so it reaches only what is opened to customers on purpose.
 */
export const CUSTOMER_ROLE = 'customer'
/** A reseller's people (M17 part 3): also outside the staff ladder. */
export const RESELLER_ROLE = 'reseller'

const rank: Record<Role, number> = { viewer: 0, member: 1, admin: 2, owner: 3 }

export const roleInfo: Record<Role, string> = {
  owner: 'Full control, including the instance and other admins.',
  admin: 'Manage team, servers, projects and AI agents.',
  member: 'Deploy and operate projects.',
  viewer: 'Read-only access.',
}

/** True when `role` is at least `min`. Unknown roles get no access. */
export function hasRole(role: string, min: Role): boolean {
  return role in rank && rank[role as Role] >= rank[min]
}

/** Roles that `actor` may assign to others: never above their own, and only owners make owners. */
export function assignableRoles(actor: string): Role[] {
  if (actor === 'owner') return [...roles]
  if (actor === 'admin') return ['admin', 'member', 'viewer']
  return []
}

/**
 * Scopes for API tokens and AI agents. Operations in the registry (M3)
 * declare which scope they need. Least privilege: nothing is granted by default.
 */
export const scopes = {
  'projects:read': 'View projects and deployments',
  'projects:write': 'Create projects and deploy',
  'databases:write': 'Create, link and remove databases and storage',
  'monitoring:write': 'Manage uptime checks and alerts',
  'backups:write': 'Take, schedule, restore and delete backups',
  'secrets:write': 'Store, replace and remove secrets in the vault (never read them)',
  'servers:read': 'View servers and their health',
  'servers:write': 'Change servers and services',
  'operations:read': 'Read the audit trail',
  'customers:read': 'View hosting customers, packages and their usage',
  'customers:write': 'Manage hosting customers and packages, suspend and unsuspend',
  'mail:read': 'View mail domains, mailboxes and their DNS records (never mail)',
  'mail:write': 'Manage mail servers, domains, mailboxes and their passwords',
  'dns:read': 'See what DNS records are needed and what is at the DNS provider',
  'dns:write': 'Connect DNS providers, and add or change records there',
  'tools:call': 'Call outside tools that an admin connected over MCP',
  'team:admin': 'Manage people, tokens and agents',
} as const
export type Scope = keyof typeof scopes
export const scopeNames = Object.keys(scopes) as Scope[]

/** Scopes a user may grant: their role caps what a token can do. */
export function grantableScopes(role: string): Scope[] {
  if (hasRole(role, 'admin')) return scopeNames
  // Team, hosting customers (contact details, suspension), email and DNS stay with admins.
  const general = scopeNames.filter((s) => s !== 'team:admin' && !/^(customers|mail|dns):/.test(s))
  if (hasRole(role, 'member')) return general
  return general.filter((s) => s.endsWith(':read'))
}
