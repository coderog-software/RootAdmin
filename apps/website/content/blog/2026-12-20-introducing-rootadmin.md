---
title: Introducing RootAdmin, now in public beta
date: 2026-12-20
description: RootAdmin 0.1.0-beta.1 is out: a self-hosted, AI-native control plane for deploying and running your own servers.
---

Today we are publishing the first public release of **RootAdmin**, version **0.1.0-beta.1**, on the beta channel.

RootAdmin is a control panel you install on your own server. It deploys your code from Git with HTTPS and previews, runs your apps natively or in Docker, gives you databases and encrypted backups, watches everything, and keeps it secure. And it was designed from the first line for a world where **AI agents** do real operations work alongside people.

## Why another control panel?

Classic hosting panels are great at shared hosting and stop there. Modern deploy platforms are great at Git push deploys, but your code, data and bill live on someone else's infrastructure. And neither was built for AI agents: you either give an agent a root shell, or you give it nothing.

RootAdmin takes a different route:

- **Everything is an operation.** Deploying, scaling, attaching a domain, restoring a backup: each is a typed operation with an input schema, a scope, a minimum role and a risk level. The web UI, the API, the CLI, Terraform and MCP all use the same ones.
- **AI agents are first-class users.** Agents get their own identity, scoped tokens, an allow-list, a risk limit and a daily budget. Riskier requests wait for a human. Everything lands in a hash-chained audit trail.
- **Light and native by default.** The installer sets up three small systemd services. Your sites run natively as sandboxed services. Docker is one click away when you need it, not a requirement.

## What is in 0.1

This first release covers the whole lifecycle, built module by module:

- Git deployments with previews, blue/green deploys and rollbacks
- Native static, Node.js, PHP and Python runtimes, workers and cron, plus Docker and Docker Compose
- Postgres, MySQL, MariaDB, Redis, Valkey and S3 storage, with encrypted backups
- Metrics, logs, uptime checks, privacy-first analytics and alerts
- A built-in MCP server, an AI copilot, agent policies, approvals and runbooks
- A Security centre: scans, firewall, edge protection, secrets vault, vulnerability scanning, SSO and agent mutual TLS
- Multi-server projects on a WireGuard mesh, scale to zero and an HA control plane
- Customers, packages, resellers, white label and WHMCS for hosting providers
- Imports from Vercel, Netlify and cPanel, a plugin SDK and a Terraform provider

See the full [changelog](/changelog/) and every [architecture decision](/docs/architecture/) behind it.

## Try it

On a fresh Debian or Ubuntu server:

```sh
curl -fsSL https://rootadmin.io/install.sh \
  | sudo sh -s -- --channel beta --domain panel.example.com --email you@example.com
```

Then follow the [quick start](/docs/quick-start/). This is a beta: try it on servers you can rebuild, and tell us what breaks on [GitHub](https://github.com/coderog-software/RootAdmin/issues).

RootAdmin is open source under the Apache-2.0 licence. We can't wait to see what you and your agents build with it.
