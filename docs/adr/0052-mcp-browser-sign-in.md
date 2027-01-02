# 0052. Browser sign-in for MCP clients

Date: 2026-12-31
Status: Proposed

## Context

Connecting an AI app to `/mcp` meant making an API token and pasting it into a header. Claude on
the web cannot send one at all. MCP clients can instead sign a person in with OAuth 2.1, given
only the server's address. A token made for a person also runs high-risk operations at once,
which is right for that person's script but not for an AI model acting for them.

## Decision

- **The panel is the OAuth server for one resource, its own `/mcp`**, written by hand like the
  MCP server (ADR 0007). No new dependency.
- **Clients are known by a Client ID Metadata Document**: the client id is an https address whose
  document names the app and its return addresses. No registration endpoint, so nobody can fill
  the database or register a made-up name. The document is fetched through `safe_http`, and the
  Allow screen shows the domain it came from. Clients that only support dynamic registration
  use an API token.
- **Public clients, PKCE with S256, exact return addresses** (any port on loopback, as RFC 8252
  says), `iss` in answers, and `resource` must be this panel. A client or return address we
  cannot trust gets our own error page, never a redirect.
- **Short tokens.** Codes last 60 seconds, access tokens an hour, refresh tokens 60 days and are
  replaced on use. Only hashes are stored. Using a code twice, or an old refresh token more than
  a minute later, ends the connection. They have their own table, so they do not work on the
  REST API.
- **Three levels cap the person's current role** on every request: read, operate, full.
- **An app is not its person.** High-risk operations and those that take a command wait for
  approval. The person may approve their own app's request in the web UI, because they could
  run it there themselves. Critical ones keep the two-person rule.
- **`/oauth/authorize` answers before the session.** The session cookie is SameSite=Strict, so a
  visit from another site comes without it, and starting a new session would sign the person
  out. A small page moves on to `/oauth/consent` from our own site instead.
- Hosting customers and resellers cannot connect apps.

## Consequences

- Claude on the web needs a panel that the internet can reach over https. Claude Code only needs
  the person's computer to reach it.
- The panel must be able to reach the client's document address at the moment of connecting.
- An app on the person's own computer cannot be proved to be the one it names; the Allow screen
  warns about that for loopback addresses.
- Everything an app asks for is in the audit log as "person via app".
