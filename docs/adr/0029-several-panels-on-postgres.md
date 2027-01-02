# ADR 0029: Several panels on Postgres (M16 part 4)

- Status: proposed (2026-12-13)

## Context
The panel is one Node process with a SQLite file. If its server fails, the panel is gone
until it is restored, although the apps keep running. M16 asks for a control plane that
survives a server failure, while a small install must stay one process and one file.

## Decision
- **SQLite stays the default.** `DB_CONNECTION=pg` with `DATABASE_URL` switches to Postgres
  (driver `pg`, approved by the user as the one new dependency). `DB_SSL=true` turns on TLS
  with certificate checks; `DB_POOL_MAX` sets the pool size (default 10). The same
  migrations run on both, and the whole test suite runs on both.
- **Several panel processes share one Postgres.** Every process serves the UI, API, MCP and
  agents. Each needs the same `APP_KEY` (sessions, encrypted columns, the vault and the CA
  keys depend on it) and `LIMITER_STORE=database` so rate limits are shared (table
  `rate_limits`). A load balancer or DNS in front picks a process.
- **What a single process used to own is now shared or claimed:**
  - Operations were already claimed with a conditional update (ADR 0006), and cron minutes
    and wakes too.
  - The scheduler runs in one process at a time: it holds a lease row in `panel_leases`
    (150 seconds, renewed every minute). If that process dies, another takes over within
    about 2.5 minutes.
  - Keys made once (the panel's mTLS identity, the registry CA) are inserted with "insert,
    ignore if present", then read back, so two processes starting together agree on one.
  - Settings are cached for 5 seconds only, so a change in one process reaches the others.
- **Agents fail over.** `fallback_urls` in `agent.json` lists up to 9 more panel URLs. When a
  panel cannot be reached or answers 502, 503 or 504, the agent tries the next and stays
  with the one that answered. Other errors (401, 400) do not fail over. With mutual TLS,
  `AGENT_MTLS_URL` may list several URLs, comma-separated; all panels share one identity,
  so the pin does not change.
- **Backups:** the built-in panel backup copies the SQLite file only. On Postgres it refuses
  and points to `pg_dump` or the provider's backups.

## Consequences
- High availability of Postgres itself (replicas, failover) is the operator's job or the
  provider's; RootAdmin does not run it.
- Scheduled jobs can be up to about 2.5 minutes late after the scheduler's process dies.
- Tested end to end with two panel processes on Postgres 18: an agent enrolled through one,
  that panel was killed, and a ping requested on the other still ran.
