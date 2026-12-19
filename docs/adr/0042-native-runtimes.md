# 0042. Native runtimes: sites and apps without Docker

Date: 2026-12-19
Status: Accepted

## Context

The installer (ADR 0041) no longer installs Docker, and the owner chose "Native runtimes,
Docker opt-in": a default server should still host sites and apps, and Docker should stay
for those who want containers. Builds and deploys were Docker-only (images, containers).

## Decision

- **Same contract, new engine.** The panel keeps its build and deploy flow. `build.run`
  gets an `engine` (`""` automatic, `native`, `docker`) from the project's new `runtime`
  setting. A native build is recorded by the agent under the same image name
  (`rootadmin/<slug>:<n>`), so `container.run`, `container.remove` and `container.logs`
  find it and act natively. Blue/green deploys, health checks, rollbacks by redeploying an
  older build, limits and previews work unchanged.
- **Automatic** builds natively on servers with `native.enabled`; a project that cannot
  build natively (PHP, a Dockerfile) falls back to Docker when Docker is on, otherwise the
  build fails with a clear message.
- **Static sites** have no process. The output (copied without `.git`, `.env`,
  `node_modules`, owned by root) is served by Caddy's `file_server`; the agent swaps the
  route's proxy for the folder when every upstream of the route is a static copy. The
  panel cannot send a root (the field is not in the JSON).
- **Node apps** run as systemd services under a per-project system user, with the panel's
  memory and CPU limits and strict sandboxing; they listen on their loopback port (`PORT`,
  `HOST`, `HOSTNAME`, `NITRO_*` are set by the agent). Node.js 24 is downloaded once from
  nodejs.org and checked against its pinned sha256.
- **Builds** run as the project's user through `systemd-run` with a read-only system, no
  home folders, a private `/tmp`, 3 GB memory and 1,024 tasks.
- Each project keeps its 5 newest builds plus any build a running copy uses.
- The installer turns on `native.enabled`; agents report a `native` fact shown on the
  server page.

## Consequences

- A fresh server hosts static sites and Node apps with only the panel, Caddy and the agent
  running, plus one small service per app.
- Not native yet: PHP (added in ADR 0043), Python, workers, cron jobs (added in ADR 0044), copies on other servers,
  per-app resource stats. Those still need Docker. Databases and catalogue apps stay on
  Docker.
- The project user and systemd sandbox are the isolation boundary natively, weaker than a
  container's namespaces but with no runtime overhead. Docker remains available per project.
