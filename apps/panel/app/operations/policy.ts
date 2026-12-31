import { hasRole } from '#app/access'
import type { Actor } from '#services/actor'
import type { OperationDefinition } from '#app/operations/registry'
import { denyCustomerOperation } from '#app/operations/customer_access'
import { denyResellerOperation } from '#app/operations/reseller_access'

/**
 * Approval policy. Pure functions, so the rules are easy to read and test.
 *
 * - low / medium: run straight away.
 * - high: run straight away for people; AI agents need a person to approve, and so
 *   do apps a person connected over MCP: that person approves in the web UI.
 * - critical: always needs a second person. A sole admin may approve their own.
 *
 * AI agents also have a policy (M14): which operations they may request, the
 * highest risk that runs without approval, and a daily limit.
 */

export const AUTO_RUN_LEVELS = ['none', 'low', 'medium', 'high'] as const
export type AutoRunLevel = (typeof AUTO_RUN_LEVELS)[number]

export type AgentPolicy = {
  /** Operation names it may request; null means anything its role and scopes allow. */
  operations: string[] | null
  /** Highest risk that runs without a person approving. Critical always needs one. */
  autoRunMaxRisk: AutoRunLevel
  /** Operations per rolling 24 hours; null means no limit. */
  dailyLimit: number | null
}

/** Today's behaviour for agents without a saved policy. */
export const DEFAULT_AGENT_POLICY: AgentPolicy = {
  operations: null,
  autoRunMaxRisk: 'medium',
  dailyLimit: null,
}

const riskRank: Record<string, number> = { none: -1, low: 0, medium: 1, high: 2, critical: 3 }

/** Why an agent's policy refuses `def`, or null. `usedToday` counts its last 24 hours. */
export function denyByPolicy(
  def: OperationDefinition,
  policy: AgentPolicy,
  usedToday: number
): string | null {
  if (policy.operations && !policy.operations.includes(def.name)) {
    return `This agent's policy does not allow ${def.name}`
  }
  if (policy.dailyLimit !== null && usedToday >= policy.dailyLimit) {
    return `This agent reached its limit of ${policy.dailyLimit} operations in 24 hours`
  }
  return null
}

/** Why `actor` may not request `def`, or null when allowed. */
export function denyRequest(def: OperationDefinition, actor: Actor): string | null {
  if (actor.kind === 'anonymous') return 'Sign in first'
  // Hosting customers (M17): an allow-list instead of roles; inputs are checked next.
  if (actor.customerId) return denyCustomerOperation(def, actor)
  if (actor.resellerId) return denyResellerOperation(def, actor)
  if (!hasRole(actor.role, def.minRole)) return `Needs the ${def.minRole} role or higher`
  if (actor.scopes && !actor.scopes.includes(def.scope)) {
    return `Token is missing the "${def.scope}" scope`
  }
  return null
}

/**
 * Filing something under a hosting customer (M17) needs what customer
 * operations need: the admin role and, for tokens, the customers:write scope.
 */
export function denyCustomer(input: { customerId?: string | null }, actor: Actor) {
  if (!input.customerId || actor.kind === 'system') return null
  // A reseller's people (M17 part 3): reseller_access.ts already checked the customer is theirs.
  if (actor.resellerId) return null
  if (!hasRole(actor.role, 'admin')) return 'Only admins can file things under a hosting customer'
  if (actor.scopes && !actor.scopes.includes('customers:write')) {
    return 'Token is missing the "customers:write" scope'
  }
  return null
}

export function needsApproval(
  def: OperationDefinition,
  actor: Actor,
  policy: AgentPolicy = DEFAULT_AGENT_POLICY
): boolean {
  if (actor.kind === 'system') return false
  if (def.risk === 'critical') return true
  // An app acting for a person is not that person's click (ADR 0052).
  if (actor.connectionId) return def.risk === 'high' || def.takesCommand === true
  if (actor.kind === 'human') return false
  return riskRank[def.risk] > riskRank[policy.autoRunMaxRisk]
}

/** Why `approver` may not decide on a request by `requesterId`, or null when allowed. */
export function denyDecision(
  def: OperationDefinition,
  requesterId: number | null,
  approver: Actor,
  activeAdmins: number,
  /** The request came from an app the requester connected over MCP. */
  fromConnection = false
): string | null {
  if (approver.kind !== 'human') return 'Only people can approve operations'
  if (approver.scopes || approver.connectionId)
    return 'Approvals are made in the web UI, not with API tokens'
  // What people run without approval, they may confirm for their own app.
  if (fromConnection && requesterId === approver.id && def.risk !== 'critical') {
    return hasRole(approver.role, def.minRole) ? null : `Needs the ${def.minRole} role or higher`
  }
  if (!hasRole(approver.role, 'admin')) return 'Only admins can approve operations'
  if (!hasRole(approver.role, def.minRole)) return `Needs the ${def.minRole} role or higher`
  if (requesterId === approver.id && activeAdmins > 1) {
    return 'Another admin must approve your own request'
  }
  return null
}
