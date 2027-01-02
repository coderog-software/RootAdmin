# ADR 0021: Edge protection and rate limits without Caddy plugins

- Status: proposed (2026-12-13)

## Context
M15 asks for a WAF and rate limits. Caddy has no rate limiter or WAF in its standard
build; the common answers are plugins (caddy-ratelimit, Coraza), which mean a custom
Caddy build on every server and a much larger attack surface. RootAdmin should stay
small and run on stock Caddy.

## Decision
- **Per-domain protection** (`domains.protection`, set with `domain.protect.set`, admin,
  high risk) is written by the agent as a Caddy `subroute` in front of the proxy, using
  only standard handlers and matchers:
  - only-allow and deny lists of IPs or CIDR blocks (`client_ip`, answers 403);
  - blocked paths (`path`, answers 404), with an opt-in list of common probe paths such
    as `/.env` and `/.git/*`;
  - a request body limit (`request_body`, answers 413);
  - security headers: HSTS, `nosniff`, `X-Frame-Options: SAMEORIGIN`, referrer policy.
- **Rate limits come from the access log** the agent already receives (M11). The agent
  counts requests per site and address per minute in memory. An address over the
  limit is blocked (429) for the chosen minutes; blocks are written into Caddy at most
  every 15 seconds and removed when they expire. Addresses in the allow list and
  loopback are never blocked, and each site keeps at most 1,000 blocks.
- **Blocks stay on the server.** Only `server.edge.bans` (read-only) returns the current
  list to the panel. Counts are never stored.
- Block routes carry an `@id`, so an agent that restarts (and so has lost its in-memory
  list) removes old blocks from Caddy at start-up instead of leaving them forever.
- The panel validates everything and the agent validates it again.

## Consequences
- No plugin and no new dependency.
- The rate limit reacts within about 15 seconds, not per request: it stops floods and
  scrapers, not a single burst. A per-request limiter would need a Caddy plugin and
  can be added later as an option.
- This is not a full WAF: there is no request-body inspection (such as SQL injection
  rules).
