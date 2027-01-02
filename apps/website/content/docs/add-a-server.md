---
title: Add a server
description: Enroll more servers with the RootAdmin agent, and choose what each one may do.
group: Getting started
order: 3
---

The server you installed RootAdmin on is already enrolled. To deploy to more machines, add each of them: that installs the RootAdmin **agent** there. The agent is a single static Go binary that connects out to your panel over HTTPS. It never opens a port, so servers behind NAT work too.

## 1. Add it in the panel

Open **Servers** and add a server. The panel shows one command with a **one-time code**. The code works once and expires after 24 hours.

## 2. Run the command on the new server

Run it as root on a server with Debian 12 or 13, or Ubuntu 22.04, 24.04 or 26.04. It installs the agent and Caddy, connects the server to your panel, and sets it up to host sites. The server appears as **online** within seconds.

| Add | To |
| --- | --- |
| `--with-docker` | Also install Docker, for container apps, databases and projects on several servers |
| `--agent-only` | Only watch the server: metrics, logs and security scans, without hosting sites |

Point the domains of sites on this server at it, and open ports **80** and **443**. The agent itself needs no open port.

## 3. Choose what the agent may do

The agent's own `agent.json` is the final word: whatever the panel asks, the agent only does what this file allows. Useful switches:

| Setting | What it allows |
| --- | --- |
| `allowed_services` | Services the panel may restart, for example `["nginx"]` |
| `edge.caddy_admin_url` | Domains with automatic HTTPS through a local Caddy (`unix:///run/rootadmin-caddy/admin.sock`, which the command sets) |
| `builds.enabled` | Building and deploying projects on this server |
| `docker.manage` | Installing Docker from the panel |
| `firewall.enabled` | Managing ufw rules from the Security centre |
| `fleet.enabled` | Joining the WireGuard mesh for multi-server projects |

See the [agent reference](/docs/reference/agent/) for every setting.

## Turn on mutual TLS

For extra protection, the panel can require mutual TLS from agents, with certificates pinned on both sides and renewed automatically. See [Security](/docs/security/#agent-mutual-tls).
