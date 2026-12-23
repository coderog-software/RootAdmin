---
title: Team, roles and API tokens
description: Invite people, choose their roles, and create API tokens with exactly the scopes they need.
group: Guides
order: 41
---

## Roles

| Role | What it can do |
| --- | --- |
| **Owner** | Everything, including other owners. The last owner cannot be removed. |
| **Admin** | Manage the team, settings, servers, security, customers and anything high-risk. |
| **Member** | Day-to-day work: projects, deploys, domains, databases, monitoring. |
| **Viewer** | Read-only. |

Roles are checked on the server for every request. Nobody can grant a role above their own.

## Invite people

Open **Settings → Team** and invite by email. Invite links work once, expire after seven days, and are built from your panel's own URL. If you set up [single sign-on](/docs/security/#single-sign-on-oidc), people can also be created automatically on first sign-in.

## API tokens

Personal tokens live under **Settings → API tokens**. A token:

- starts with `ra_` and is shown once; only a hash is stored,
- carries explicit **scopes**, and never more than its owner's role,
- expires, and stops working if its owner is disabled.

Common scopes:

| Scope | Allows |
| --- | --- |
| `servers:read`, `servers:write` | Servers, domains, firewall and edge |
| `projects:read`, `projects:write` | Projects, builds, deploys, variables |
| `databases:write` | Add-ons and their links |
| `backups:write` | Backup targets, schedules, runs and restores |
| `monitoring:write` | Uptime checks, alert channels and rules |
| `secrets:write` | The secrets vault |
| `customers:read`, `customers:write` | Hosting customers, packages and billing |
| `operations:read` | The operation history |
| `team:admin` | Team, settings, AI agent policies, plugins |
| `tools:call` | Outside MCP tools and plugin operations |

AI agents get tokens the same way, from their own page. See [AI agents and MCP](/docs/ai-agents-and-mcp/).

## Approvals

High-risk requests from AI agents, and every critical request, wait in **Approvals** for an admin who is not the requester.

## Audit trail

Every request, from the UI, API, CLI, MCP, Terraform or a runbook, is recorded in the **Audit trail**. It is append-only and hash-chained: **Verify chain** recomputes every hash and reports the first event that was edited or deleted.
