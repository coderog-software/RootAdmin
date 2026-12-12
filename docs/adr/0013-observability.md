# ADR 0013: Observability without an observability stack

- Status: proposed (2026-12-12)

## Context
Module M11 needs runtime logs, metric history and charts, uptime checks and alerts. The
usual answer (Prometheus, Loki, Grafana, Alertmanager) is several services and gigabytes
of RAM, which conflicts with keeping RootAdmin light. Request logs, web analytics and
email delivery are planned for a second M11 PR.

## Decision
- **Metrics ride the heartbeat.** The agent already reports load, memory, disk and uptime
  every 30 seconds. It now adds CPU % (a delta of `/proc/stat` counters) and, when Docker
  features are on, CPU and memory for each managed container (`docker stats --no-stream`).
  The panel keeps one sample per server per minute in SQLite for 7 days. That is about
  10,000 small rows per server, and they are pruned every hour.
- **Charts are plain SVG** (`metric_chart.vue`), with no chart library: one series per
  chart, a crosshair tooltip that also works from the keyboard, and a data table.
- **Logs on demand.** A `container.logs` job returns the last 500 lines of an app or
  add-on container through the live job log. Nothing is shipped or stored centrally.
  Viewing logs needs the member role and is recorded in the audit trail, because logs can
  contain secrets.
- **Uptime checks run in the panel's scheduler** (the M9 minute timer). They use the same
  conditional-UPDATE claim as cron, so checks never run twice when several panels are up.
  2xx and 3xx count as up, and two failures in a row mark a check down.
- **Outbound requests are guarded.** Uptime checks and webhooks go through `safe_http`.
  Every resolved address is checked when the connection is made (no DNS-rebinding
  window), private, loopback and link-local ranges are refused, redirects are not
  followed, no proxy is used and response bodies are capped. Set
  `MONITOR_ALLOW_PRIVATE=true` to monitor internal services on purpose.
- **Alerts notify on change only.** Stateful events (server offline, CPU above a limit for
  5 minutes, memory for 3 minutes, disk, uptime down) keep a firing state per rule and
  subject, and send one message when they start and one when they end. One-off events
  (deploy failed, cron failed) send each time. Delivery runs in the background so a slow
  endpoint never blocks a heartbeat or an operation.
- **Channels**: Slack and Discord incoming webhooks (host-checked), and generic https
  webhooks signed with HMAC-SHA256 (`X-RootAdmin-Signature: sha256=…`). Channel URLs are
  stored encrypted. Only admins add or remove channels or see signing keys.

## Consequences
- No new dependencies in the panel or the agent, and no extra services to run.
- SQLite holds the history. For many servers, the Postgres option of ADR 0004 applies.
- Email, request logs from Caddy and privacy-first analytics follow in M11 part 2.
