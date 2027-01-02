# ADR 0039: Plugins as outside services (M18)

- Status: accepted (2026-12-19; the owner chose "separate services over HTTPS")

## Context
The plan promises "plugins over forks": runtimes, DNS providers, billing adapters and tools
added without core edits. Plugin code running inside the panel would hold every secret the
panel holds (APP_KEY, the vault, agent credentials), which breaks the standing rule to stay
secure and lightweight. Config-only plugins could not add logic.

## Decision
- **A plugin is its own HTTP service, in any language.** No plugin code runs in the panel.
  `@rootadmin/plugin-sdk` (zero dependencies) implements the protocol for Node.
- **Manifest** at `<url>/rootadmin-plugin.json`: `protocol` 1, `id`, `name`, `version`,
  `scopes`, `operations[]` (fields from the same field types the panel uses, `risk`
  low/medium/high, `minRole` member/admin, `timeoutSeconds` up to 600), `events[]`. Checked
  strictly; anything unexpected is refused. Plugins may only ask for member-level scopes and
  only one-off events (threshold alerts stay with alert rules).
- **Pairing once, no secrets through people.** The plugin prints a setup code when it
  starts. `plugin.install` (admin, high risk) reads the manifest, creates an **AI-agent
  user** (role member) and a token with exactly the manifest's scopes, makes a signing
  secret, and posts `{setupCode, pluginId, secret, token, panelUrl}` to `/connect`. The
  plugin accepts it only with its setup code, once. A refused pairing removes the agent,
  token and row again.
- **Signed calls.** Operation runs and events are POSTs with `X-RootAdmin-Plugin`, a unique
  `X-RootAdmin-Delivery` and `X-RootAdmin-Signature: t=..,v1=HMAC-SHA256(secret, t.path.body)`.
  The SDK refuses old (over 5 min), replayed or badly signed requests. All panel requests go
  through `safe_http` (https only; private addresses only when the admin ticked it, which
  also allows http), with capped replies.
- **Plugin operations are ordinary operations**, named `plugin.<id>.<name>`, scope
  `tools:call`, with the manifest's risk and role. So they appear in the UI, the REST API, the
  CLI and MCP, and approvals, AI-agent policies and the audit trail apply. Input is
  validated against the manifest's fields before the plugin sees it.
- **What the plugin does back** goes through the REST API with its own token, as its own AI
  agent: policies, approvals and the audit trail apply to it like to anyone.
- **Changes need approval.** `plugin.refresh` keeps a changed manifest aside; `plugin.approve`
  puts it into use, unless it asks for more scopes (then: remove and install again).
  `plugin.set` turns a plugin off (its operations go, events stop, its agent is disabled so
  the token stops working). `plugin.remove` also revokes its tokens.
- **Several panels** (ADR 0029): each panel syncs the registry from the `plugins` table at
  boot and every 30 seconds.

## Consequences
- A plugin is as trusted as an AI agent with its scopes, and no more.
- Plugins can't add UI pages yet; their operations show in the standard operation form.
- DNS providers and runtimes as plugins build on this contract later (a plugin operation
  that the panel calls at a defined point).
- No new runtime dependencies.
