# ADR 0018: Runbooks with schedule and alert triggers

- Status: proposed (2026-12-13)

## Context
Teams repeat the same fixes: restart a project when its uptime check fails, back up a
database every night, check health after a deploy. M14 asks for runbooks that a person,
a schedule or an alert can start, without giving up the approval and audit rules every
other change follows.

## Decision
- **A runbook is an ordered list of operations** (at most 20), each with a JSON input.
  Inputs can use placeholders (`{{serverId}}`, `{{projectId}}`, `{{addonId}}`,
  `{{checkId}}`, `{{event}}`, `{{subject}}`, `{{message}}`) that an alert fills in.
- **Every step is a normal operation request**, made as the runbook's "runs as" account
  through `OperationEngine.request`. Roles, token scopes, agent policies, approvals and
  the audit log all apply. A step that needs approval leaves the run `waiting` until a
  person decides; a failed or rejected step stops the run.
- **"Runs as" is the admin who saves it or an AI agent**, never another person. Running
  as an agent means the agent's policy (allow-list, auto-run risk, daily limit) limits
  what the runbook can do on its own.
- **Saving validates every step**: known operation, allowed for the runs-as account, no
  secret fields (runbooks never store secrets), no unknown placeholders, and the input
  must pass the operation's validator with sample values. Runbooks cannot start runbooks.
- **Triggers**: manual (`runbook.run`), a five-field cron schedule run by the panel
  scheduler, or an alert rule. A claim on `last_run_at` makes sure two panel processes
  never start the same run; alert runbooks also wait for a cooldown and never overlap.
- **Changes go through operations** (`runbook.set`: admin, high risk; `runbook.remove`
  and `runbook.run`: admin, medium), so they are audited. The engine tells runbooks when an
  operation settles; the scheduler also sweeps unfinished runs once a minute.

## Consequences
- No new dependency and no separate workflow engine: runs are rows that advance one
  step at a time.
- No branching or loops yet. A failed step stops the run; the person reads the error.
