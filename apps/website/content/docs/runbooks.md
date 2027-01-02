---
title: Runbooks and outside tools
description: Chain operations into runbooks that run by hand, on a schedule or when an alert fires, and call tools from other MCP servers.
group: Guides
order: 32
---

## Runbooks

A runbook is a list of up to 20 operations that run in order. Open **Runbooks** to create one:

| Setting | Meaning |
| --- | --- |
| Runs as | The admin saving it, or an **AI agent**, so that agent's policy and approvals apply |
| Steps | Operations and their inputs, as JSON |
| Trigger | Manual, a cron schedule, or an alert rule |
| Cooldown | Minutes to wait before an alert can start it again |

Inputs can use placeholders filled from the alert that started the run: `{{serverId}}`, `{{projectId}}`, `{{addonId}}`, `{{checkId}}`, `{{event}}`, `{{subject}}` and `{{message}}`.

Example: when the `server.memory` alert fires, restart a service the agent allows, then run a security scan of that server.

```json
[
  { "operation": "server.service.restart", "input": { "serverId": "{{serverId}}", "service": "php8.4-fpm" } },
  { "operation": "server.security.scan", "input": { "serverId": "{{serverId}}" } }
]
```

Each step is requested as the runs-as account, so a runbook can never do more than that account may.

## Outside tools over MCP

RootAdmin is also an MCP **client**. Admins can connect outside MCP servers on the **MCP tools** page, with a URL and an optional token.

- After connecting, RootAdmin lists the server's tools. Turn on only the ones you want. Turning one on **approves it exactly as it is described now**.
- If a tool's description or input schema changes later, it is blocked until an admin approves it again. This protects against a server quietly changing what a tool does.
- Calling a tool is the `mcp.tool.call` operation: high risk, scope `tools:call`. AI agents see the approved tools with `list_outside_tools`.

OAuth sign-in and local (stdio) MCP servers are not supported yet.
