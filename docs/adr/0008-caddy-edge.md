# ADR 0008: Caddy as the edge proxy, driven by the agent

- Status: accepted (2026-12-12, chosen by the project owner)

## Context
Module M6 needs custom domains with automatic HTTPS on every server. Options were Nginx
plus certbot, Traefik, or Caddy. Nginx needs a separate ACME client, config templating and
reloads. Traefik is built around container labels. Caddy issues and renews certificates
itself (Let's Encrypt and ZeroSSL, OCSP stapling, HTTP to HTTPS redirects) and has a JSON
admin API, so no config files or reload commands are needed.

## Decision
- Caddy runs on each server; its admin API stays on loopback (`127.0.0.1:2019`).
- The panel stores the desired domains. On every change it sends the full route set for
  that server to the agent (`edge.apply`), so applying is idempotent and self-healing.
- The agent reads the Caddy config, replaces only its own HTTP server (`rootadmin`, listening
  on `:443`) and writes it back with `POST /config/` and `If-Match`, so a concurrent change
  fails instead of being overwritten. `POST /load` is not used because it ignores `If-Match`.
- Other Caddy servers are left alone; if one already listens on `:443` the agent refuses.
- Upstreams must be loopback or private IPv4 (checked by the panel and again by the agent),
  so the edge can never become an open proxy.
- `edge.status` dials the local TLS port with the domain as SNI and reports issuer,
  expiry and whether the chain verifies.

## Consequences
- No new dependencies in the panel or agent (Go standard library only).
- Edge is opt-in per server (`edge.caddy_admin_url` in `agent.json`).
- Config set through the admin API lives in Caddy's autosave; run Caddy with `--resume`
  (the `caddy-api` systemd unit) so domains survive a restart. The agent also re-applies
  on the next domain change.
- Wildcards, on-demand TLS and per-domain options come later.
