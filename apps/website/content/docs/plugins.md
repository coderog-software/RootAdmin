---
title: Plugins
description: Extend RootAdmin with plugins: separate services over signed HTTPS whose operations appear everywhere.
group: Guides
order: 82
---

A RootAdmin plugin is a **separate service** you run anywhere reachable over HTTPS. It is not code loaded into the panel, so a plugin cannot read the panel's memory, database or secrets.

## How it works

- You install a plugin with its URL and a one-time **setup code**. The panel and the plugin pair, and from then on every request between them is **signed** (HMAC over the timestamp, path and body).
- The plugin describes its operations. They appear as `plugin.<id>.<name>` in the operation catalog, the CLI and MCP, with the scope `tools:call`, so roles, policies, approvals and the audit trail apply to them like any other operation.
- The plugin acts in RootAdmin as its **own AI-agent user** with a scoped token, so it can only do what you allow.
- Plugins can receive events from alerts.

## Install a plugin

Admins open **Plugins**, enter the plugin's URL and setup code, review what it asks for, and **approve** it. Plugins can be refreshed, turned off or removed at any time.

## Write a plugin

The [Plugin SDK](/docs/reference/plugin-sdk/) (`packages/plugin-sdk`, zero dependencies) implements the protocol for Node.js. The repository includes an example plugin in `plugins/example-hello`.
