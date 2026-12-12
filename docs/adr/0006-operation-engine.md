# ADR 0006: Operations as the single path for change, on a database-backed queue

- Status: proposed (2026-12-12)

## Context
People (web UI), API tokens, the CLI, MCP clients and AI agents must all change the system
through the same rules: validation, permissions, approvals, retries and an audit trail.
The plan listed BullMQ (Redis) for jobs.

## Decision
- Every change is an **operation** defined once with `defineOperation()`: a stable name,
  version, Vine input schema, required token scope, minimum role, risk level and handler.
  The registry is the catalog that the UI, REST API and (in M5) MCP tools are built from.
- The **engine** validates, authorises, applies the approval policy, stores the operation and
  runs it. Policy: low/medium run straight away; high needs a human approver when requested
  by an AI agent; critical always needs a second human admin (a sole admin may self-approve).
- The **queue is the `operations` table**, worked by an in-process worker (4 at a time).
  Claims and decisions are conditional updates, so two workers or two admins cannot both win.
  On boot, interrupted idempotent operations are re-queued and the rest are parked as
  `needs_recovery` for a person. Idempotent operations retry with exponential backoff.
- Clients can send an `Idempotency-Key`; a repeat returns the original operation and a
  different request with the same key gets 409.

## Consequences
- No Redis for a single-node install: smaller footprint and fewer moving parts.
- Throughput is bounded by the database, which is ample for control-plane work. If a fleet
  install (M16) needs more, BullMQ can be added behind the same engine interface.
