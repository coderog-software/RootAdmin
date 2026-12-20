---
title: AI agents and MCP
description: Connect Claude or any MCP client to RootAdmin, with scoped tokens, policies, approvals and a full audit trail.
group: Guides
order: 30
---

RootAdmin has a built-in **MCP server** at `/mcp`. Every operation your token may run becomes a tool with its input schema and annotations (read-only, destructive, idempotent), so an AI agent can deploy, scale, restart, investigate and more, with nothing to install.

## 1. Create an AI agent

Open **AI agents** and create one, for example *Deploy bot*. An agent is its own principal:

- it has a role (at most **member**) and can never sign in to the web UI,
- its tokens carry explicit **scopes**, such as `projects:read`, `projects:write`, `servers:read` or `operations:read`, and expire,
- it stops working the moment you disable it.

Create a token for it and copy it (it starts with `ra_` and is shown once).

## 2. Connect your MCP client

**Claude Code:**

```bash
claude mcp add --transport http rootadmin https://panel.example.com/mcp \
  --header "Authorization: Bearer ra_..."
```

**Other clients** (JSON config):

```json
{
  "mcpServers": {
    "rootadmin": {
      "type": "http",
      "url": "https://panel.example.com/mcp",
      "headers": { "Authorization": "Bearer ra_..." }
    }
  }
}
```

The server speaks the stateless MCP **2026-07-28** revision and the initialize-based 2025-11-25, 2025-06-18 and 2025-03-26 revisions, over streamable HTTP. Requests with a foreign `Origin` header are refused.

## 3. Set the agent's policy

On the agent's page, under **Policy**:

| Setting | What it does |
| --- | --- |
| **Allowed actions** | Any action its role and scopes allow, or only the ones you pick |
| **Runs without approval up to** | The highest risk (none, low, medium, high) it may run on its own |
| **Operations per 24 hours** | A daily budget; requests beyond it are refused |

MCP `tools/list` only shows the tools the policy allows. Critical operations always need a person.

## 4. Approve what matters

A request above the agent's risk limit is created as **awaiting approval**. It shows up in **Approvals** with its input, and an admin who is not the requester approves or rejects it. Over MCP, the tool returns a link and the agent can check later with `get_operation`.

## Watch what agents do

Each agent's page shows its requests, denials and failures over 24 hours, 7 days or 30 days, with the input and result of each. Everything is also in the **Audit trail**, which is append-only and hash-chained.

## Extra tools for agents

Besides one tool per operation, the MCP server has `list_servers`, `list_operations` and `get_operation`, and `list_outside_tools` when you have connected outside MCP servers (see [Runbooks and outside tools](/docs/runbooks/#outside-tools-over-mcp)).
