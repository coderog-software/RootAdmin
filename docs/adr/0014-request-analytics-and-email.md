# ADR 0014: Request stats, privacy-first analytics and email alerts

- Status: proposed (2026-12-12)

## Context
The second part of module M11 adds request logs from the edge, web analytics and email
alerts. Hosted analytics products and log pipelines add services, cookies and personal
data. RootAdmin should stay light and should not make its users collect personal data
about their visitors.

## Decision
- **Caddy streams its access log to the agent over loopback.** When the edge is on, the
  agent adds a `rootadmin_access` logger to the Caddy config that writes JSON to
  `tcp/127.0.0.1:2021` (`edge.access_log_addr`, `"off"` to disable). The writer uses
  `soft_start`, so Caddy keeps serving if the agent is down. The listener only binds to
  loopback. Access lines are left out of Caddy's default log.
- **The agent aggregates; raw lines never leave the server.** Per host and minute it
  counts requests by status class, bytes, total and slowest response time, page views,
  unique visitors, top pages and referrer sites (100 each, then "(other)"), and keeps up
  to 60 sample requests (errors first, at most 10 successful ones).
- **Privacy rules, enforced in the agent:**
  - No cookies, scripts or fingerprinting. A page view is a successful `GET` for an HTML
    document (`Accept: text/html`, no file extension) from a client that is not a known bot.
  - A visitor is a SHA-256 hash of a random salt, host, IP and user agent. The salt lives
    only in agent memory and is replaced at each UTC midnight, so visitors cannot be
    followed across days, and the hashes are never sent.
  - Query strings and fragments are dropped from every path. Samples carry the client's
    network (/24 for IPv4, /48 for IPv6), never the full address.
  - Referrers keep only the site (host name), and same-site referrers are ignored.
- **The panel stores counts.** `POST /agent/v1/traffic` takes up to 100 buckets, validates
  them, keeps only hosts that are domains on that server, and drops minutes older than two
  days. Rows are upserted, so a retried batch adds up instead of duplicating. Retention:
  per-minute stats 30 days, top lists 30 days (at most 1,000 values per host and day),
  samples 3 days.
- **Delivery is bounded.** The agent posts finished minutes every 20 seconds in batches of
  25 (under the 1 MB body limit), at most 20 batches per tick, keeps up to 20,000 unsent
  buckets while the panel is unreachable, and flushes on shutdown.
- **Email alerts use a built-in SMTP client** (`app/services/smtp.ts`, about 200 lines on
  `node:net` and `node:tls`), not a mail library. It needs `SMTP_HOST` and `SMTP_FROM`
  (plus optional `SMTP_PORT`, `SMTP_USER`, `SMTP_PASSWORD`). TLS is required: implicit on
  port 465, otherwise STARTTLS, with certificate checks. A server without TLS is refused
  before any credential is sent, unless `SMTP_ALLOW_PLAIN=true` for a relay on the same
  host. Headers are stripped of line breaks, the body is base64, and each channel has one
  recipient, stored encrypted like webhook URLs.

## Consequences
- Still no new dependencies in the panel or the agent, and no extra services.
- The numbers are counts, not sessions: "visitors" over several days is the sum of daily
  unique visitors. Bounce rate and session paths are out of scope by design.
- Analytics only cover traffic through the RootAdmin edge (Caddy), not other proxies.
