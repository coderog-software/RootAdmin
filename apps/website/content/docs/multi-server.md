---
title: Scaling and multiple servers
description: Run more copies of an app, spread them over servers on a WireGuard mesh, let idle apps sleep, and run several panels.
group: Guides
order: 50
---

## More copies on one server

In a project's **Scaling** card, set **Copies** (1 to 10). The edge balances requests over them by least connections, retries on another copy, and checks their health. Scaling applies to the live deployment at once: new copies pass their health check before they get traffic, and removed copies stop getting traffic before they stop. Previews always run one copy.

## Copies on several servers

To spread a project over servers, they join a private **WireGuard mesh**, and builds go through a **private registry** on that mesh. This needs Docker on each server, `wireguard-tools`, and UDP port 51888 open between them.

1. On each server, set `"fleet": {"enabled": true}` in `agent.json` and restart the agent.
2. Open **Servers**, and under **Mesh and registry** choose **Join the mesh** for each server. RootAdmin gives it an address such as `10.88.0.2`. The server makes its own WireGuard key, which never leaves it.
3. Set up the **registry** on one mesh server. It only listens on its mesh address, with TLS 1.3 and a client certificate required for every request.
4. In the project, add the extra servers under **Also run on**. The next deploy pushes the build to the registry, pulls it on each server, and spreads the copies.

The first copy, workers and the edge stay on the project's own server. Projects with linked databases stay on one server for now.

## Scale to zero

In a project's **Scaling** card, set **Sleep when idle** to the idle minutes (5 to 10080) before its deployments sleep. A sleeping app costs no memory. The next request shows a short wake page while it starts. Great for previews and side projects.

## Several panels (high availability)

For a highly available control plane, run several panel processes on one Postgres database:

```sh
DB_CONNECTION=pg
DATABASE_URL=postgres://...
LIMITER_STORE=database
APP_KEY=...   # the same on every panel
```

Only one panel runs the scheduler at a time. List the other panels in each agent's `fallback_urls`; agents fail over when a panel stops answering. Back up Postgres with `pg_dump`.
