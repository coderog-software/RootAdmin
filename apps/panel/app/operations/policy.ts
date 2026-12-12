import { hasRole } from '#app/access'
import type { Actor } from '#services/actor'
import type { OperationDefinition } from '#app/operations/registry'

/**
 * Approval policy. Pure functions, so the rules are easy to read and test.
 *
 * - low / medium: run straight away.
 * - high: run straight away for people; AI agents need a person to approve.
 * - critical: always needs a second person. A sole admin may approve their own.
 */

/** Why `actor` may not request `def`, or null when allowed. */
export function denyRequest(def: OperationDefinition, actor: Actor): string | null {
  if (actor.kind === 'anonymous') return 'Sign in first'
  if (!hasRole(actor.role, def.minRole)) return `Needs the ${def.minRole} role or higher`
  if (actor.scopes && !actor.scopes.includes(def.scope)) {
    return `Token is missing the "${def.scope}" scope`
  }
  return null
}

export function needsApproval(def: OperationDefinition, actor: Actor): boolean {
  if (actor.kind === 'system') return false
  if (def.risk === 'critical') return true
  return def.risk === 'high' && actor.kind !== 'human'
}

/** Why `approver` may not decide on a request by `requesterId`, or null when allowed. */
export function denyDecision(
  def: OperationDefinition,
  requesterId: number | null,
  approver: Actor,
  activeAdmins: number
): string | null {
  if (approver.kind !== 'human') return 'Only people can approve operations'
  if (approver.scopes) return 'Approvals are made in the web UI, not with API tokens'
  if (!hasRole(approver.role, 'admin')) return 'Only admins can approve operations'
  if (!hasRole(approver.role, def.minRole)) return `Needs the ${def.minRole} role or higher`
  if (requesterId === approver.id && activeAdmins > 1) {
    return 'Another admin must approve your own request'
  }
  return null
}
