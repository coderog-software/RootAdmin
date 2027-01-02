# ADR 0017: Policies for AI agents, enforced in the operation engine

- Status: proposed (2026-12-12)

## Context
AI agents (M2) act through scoped tokens and are capped at the member role. Until now the
only extra rule was that agents need approval for high-risk operations. Teams that let an
agent work on its own want finer control: which actions it may take at all, how much
risk it may take without a person, and a ceiling on how much it can do in a day. They also
need one place to approve what agents ask for, and a way to see afterwards what an agent did.

## Decision
- **One policy per agent** (`agent_policies`): an optional allow-list of operation names
  (none means anything its role and token scopes allow), the highest risk that runs
  without approval (`none`, `low`, `medium` or `high`; critical always needs a person),
  and an optional limit of operations per rolling 24 hours. Agents without a saved policy
  keep the old behaviour (up to medium runs, high waits).
- **Enforced in `OperationEngine.request`**, the single path every change takes, so the
  UI, REST API, CLI and MCP all obey it. Refusals are audited with the reason. The rules
  themselves are pure functions in `app/operations/policy.ts`.
- **Policies change through an operation**, `agent.policy.set` (admin, `team:admin`), so
  every change is audited and agents (capped at member) can never loosen their own.
- **MCP lists only allowed tools**, and each tool says whether it will wait for approval.
- **Approvals inbox** (`/approvals`, admins): every waiting request with its requester,
  input and a note, plus recent decisions. The sidebar shows how many are waiting.
- **Activity replay** (`/agents/:id`): one timeline of an agent's operations (input,
  result, errors) and other audited actions such as refusals, for 24 hours, 7 or 30 days.

## Consequences
- An agent with `none` can still propose anything its role allows, but nothing runs
  until a person approves it: a safe way to try a new agent.
- The daily limit counts requests, including ones later rejected, so a looping agent
  stops on its own.
