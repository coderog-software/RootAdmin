# ADR 0019: Calling outside tools over MCP

- Status: proposed (2026-12-13)

## Context
Teams already run MCP servers for their other systems: issue trackers, error monitors,
chat. M14 asks for RootAdmin to call those tools, so a runbook can open an issue when a
deploy fails, or the copilot can look up an error. Outside tools are a new risk: their
descriptions and results are written by someone else, and a server can change a tool
after it was reviewed (a "rug pull").

## Decision
- **A small client in the panel** (`app/services/mcp_client.ts`), written against the
  spec without the SDK, like our server (ADR 0007). Streamable HTTP only, MCP
  2025-03-26 to 2025-11-25, JSON or event-stream replies, session ids, cursors.
- **All traffic goes through `safe_http`**: https only, no private addresses unless
  `MONITOR_ALLOW_PRIVATE` is set (then http is allowed too, for local servers), no
  redirects, no proxy, replies capped at 1 MB, timeouts on every request.
- **Admins connect servers** (`mcp.server.set`, high risk). The bearer token is stored
  encrypted with `APP_KEY` and never shown again. Changing the URL turns every tool off.
- **Tools start off.** An admin turns on each tool (`mcp.tool.set`, high risk), which
  records a SHA-256 of its name, title, description and input schema. Before every
  call the client lists the tools again; if the tool changed, the call is refused and
  the tool shows "Changed, review again" until an admin approves it again.
- **Calls are an operation**, `mcp.tool.call` (scope `tools:call`, member, high risk).
  So people, runbooks, the copilot (which can only propose it) and AI agents all use
  the same path: roles, token scopes, agent policies, approvals and the audit trail
  apply. With the default policy an agent's call waits for an admin.
- **Results are data.** Text is capped at 16 KB, the copilot and MCP tool descriptions
  say results come from outside, and a tool error fails the operation.

## Consequences
- No new dependency.
- OAuth sign-in for MCP servers is not supported yet: servers need a bearer token or
  none. Stdio servers are not supported (the panel does not start local processes).
