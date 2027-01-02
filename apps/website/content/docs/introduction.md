---
title: What is RootAdmin?
nav: Introduction
description: A self-hosted, AI-native control plane that deploys, runs, watches and secures your servers, for people and AI agents alike.
group: Getting started
order: 1
---

RootAdmin is a control panel you install on your own server. It turns one or more Linux servers into a platform where you can:

- **deploy from Git** with HTTPS, previews per branch and one-click rollbacks,
- **run apps natively** (static sites, Node.js, PHP and Laravel, Python) or in Docker and Docker Compose,
- **add databases and storage** (Postgres, MySQL, MariaDB, Redis, Valkey, S3) and back them up, encrypted,
- **watch** metrics, logs, uptime and traffic, with alerts to Slack, Discord, email or webhooks,
- **secure** servers with scans, a firewall, edge rate limits, a secrets vault, SSO and two-factor sign-in,
- **grow** to several servers on a WireGuard mesh, and run a hosting business with customers, resellers and WHMCS.

## Built for people and AI agents

Everything RootAdmin does is a typed **operation**: `project.deploy`, `addon.create`, `server.firewall.set` and more than a hundred others. The web UI, the REST API, the CLI, the Terraform provider and the built-in **MCP server** all request the same operations. Each operation has an input schema, a required scope, a minimum role and a risk level, and every request lands in a hash-chained audit trail.

That is what makes RootAdmin safe for AI agents. An agent gets its own token with explicit scopes and a policy (which operations, how much risk it may take alone, how many per day). Anything riskier waits for a human admin to approve. There is no general shell for AI.

## How it fits together

| Part | What it does |
| --- | --- |
| **Panel** | The control plane: web UI, API, MCP server, scheduler and operation engine. Node.js, SQLite by default (Postgres for several panels). |
| **Agent** | A small Go binary on every managed server. It connects out to the panel, never listens on a port, and runs only fixed actions. |
| **Caddy** | The edge on every server: domains, automatic HTTPS, rate limits and protection rules, driven by the agent. |
| **Docker** | Optional, per server. Needed for containers, database add-ons, catalogue apps and Compose stacks. |

A default install puts all three services on one server, so that server is both the panel and your first place to deploy.

## Next steps

- [Install RootAdmin](/docs/quick-start/) on a fresh server.
- [Deploy your first project](/docs/first-deploy/).
- [Connect an AI agent](/docs/ai-agents-and-mcp/) over MCP.
