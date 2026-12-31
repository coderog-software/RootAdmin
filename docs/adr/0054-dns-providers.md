# 0054. DNS records at the provider

Date: 2026-12-31
Status: Accepted

## Context

A mail domain needs six DNS records and a site needs one. Copying them by hand is where most
people get stuck. The panel only read public DNS until now. A connector for all of Cloudflare
(its API, or its MCP server) may follow, and must not need this to be built again.

## Decision

- **A connection is a login at a service**, in a table of its own: the provider, how it signs
  in (`auth`, only `token` today) and the encrypted login. DNS is the first thing that uses it.
- **Each provider is a small adapter** with three calls: list zones, read the records at a
  name, change them. It gets a function that returns the login and knows nothing about where
  that comes from. No SDKs; requests go through the same guarded client as webhooks.
- **Everything else goes through operations** (`dns.records.*`), which name a domain and never
  a provider. The pages, the API, MCP and the copilot use the same ones.
- **Missing records are added by themselves** when a connection allows it (on by default). That
  is an operation of its own, so it is in the audit trail and cannot break a deployment.
- **A record that exists is never changed automatically.** An MX record may be where live mail
  goes. A person changes one record at a time, and the answer holds the old value. For SPF the
  server is added to what is there.
- **Only names RootAdmin uses** get records, never free text, so an AI agent with this scope
  cannot write any record it likes.
- **Projects of hosting customers never cause records.** A customer could otherwise claim a
  free name in the provider's own domain.
- **Cloudflare's proxy stays off for new records**, because mail cannot pass it and Caddy needs
  to be reached for certificates. A site that has it on keeps it.

## A Cloudflare connector later

- Sign-in with OAuth (open to other apps at Cloudflare since June 2026) adds an `auth` value,
  and refreshes its token in `openProvider`. The API and the adapter stay the same.
- Tunnels, R2 or cache rules become more users of the same connection.
- Cloudflare's MCP server is for tools that people and agents call (ADR 0019). Records that
  sites depend on keep using the API, whose answers do not change with a tool's description.

## Consequences

- The panel holds a login that can move a company's domains. Only admins can connect one, and
  the pages ask for a token limited to a few domains.
- Records stay when a site or mail domain is removed.
- Only IPv4 addresses are added.
- Route 53 aliases, routing policies and records a provider locks are shown, not changed.
