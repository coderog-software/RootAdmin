import type Operation from '#models/operation'
import { visibleInput } from '#services/operation_engine'

export type Json = string | number | boolean | null | Json[] | { [key: string]: Json }

/** Operation as returned by the UI and the REST API. Sensitive input is hidden. */
export function presentOperation(op: Operation) {
  return {
    id: op.id,
    name: op.name,
    version: op.version,
    status: op.status,
    risk: op.risk,
    input: visibleInput(op) as Record<string, Json>,
    result: (op.result ? JSON.parse(op.result) : null) as Json,
    error: op.error,
    actor: { id: op.actorId, kind: op.actorKind, name: op.actorName },
    via: op.via,
    /** Asked for by an app the person connected over MCP. */
    fromApp: Boolean(op.connectionId),
    requiresApproval: Boolean(op.requiresApproval),
    decidedById: op.decidedById,
    decidedAt: op.decidedAt?.toISO() ?? null,
    decisionNote: op.decisionNote,
    attempts: op.attempts,
    maxAttempts: op.maxAttempts,
    runAfter: op.runAfter?.toISO() ?? null,
    createdAt: op.createdAt.toISO()!,
    startedAt: op.startedAt?.toISO() ?? null,
    finishedAt: op.finishedAt?.toISO() ?? null,
  }
}
