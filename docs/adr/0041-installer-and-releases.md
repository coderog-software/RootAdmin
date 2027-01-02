# 0041. Native installer, optional Docker and update channels

Date: 2026-12-19
Status: Accepted

## Context

M19 (Distribution) asks for a one-line self-host installer and update channels. RootAdmin
is an all-in-one server panel in the spirit of cPanel and OpenPanel, so it should install
like one. The project rule is secure and lightweight, and the owner decided that Docker is
optional: not installed by default, but available for people who want container apps.

## Decision

- **Native install.** `scripts/install.sh` (POSIX sh) for Debian 12/13 and Ubuntu
  22.04/24.04 installs three systemd services: the panel (bundled Node 24, own user,
  loopback port, read-only code, `ProtectSystem=strict` and other sandboxing), Caddy
  (pinned release checked against its sha512, own user, only `CAP_NET_BIND_SERVICE`) and
  the agent. The local agent enrolls over loopback with a code from the new
  `ace server:add` command.
- **Panel bundle.** Releases ship `rootadmin-panel_<version>_linux_<arch>.tar.gz`: the Node
  24 binary, production dependencies and the built panel, made by the `bundle` stage of
  `apps/panel/Dockerfile` on Debian 12 (glibc low enough for every supported system).
  Releases unpack side by side under `/opt/rootadmin/releases`; data lives in
  `/var/lib/rootadmin`.
- **Docker is optional.** Not installed by default. `--with-docker` installs the
  distribution's `docker.io`. Later, the agent job `docker.install` (operation
  `server.docker.install`, admin, high risk) does the same from the panel when
  `agent.json` has `docker.manage` (the installer sets it); it then turns on
  `builds.enabled` and restarts the agent. Agents report `docker` and `dockerInstall` facts
  so the server page shows the state.
- **Panel's own domain.** The agent's new `edge.local_routes` (loopback upstreams only) are
  added to every route set and win over panel routes for the same host, so the panel cannot
  move or drop the address it is reached on. The installer seeds Caddy with the same route.
- **Setup link.** New `SETUP_TOKEN`: when set, `/setup` creates the owner only with the
  token (compared in constant time). The installer sets it and prints the link.
- **Channels and updates.** Tags `vX.Y.Z` are stable, `vX.Y.Z-beta.N` beta (GitHub
  pre-releases). `rootadmin-update` stops the panel, copies the SQLite database, switches
  the release and the agent, and rolls all of them back if the panel does not answer.
- **Releases.** `.github/workflows/release.yml` publishes the bundles, the agent, an
  optional distroless panel image, the Terraform provider in registry layout, the scripts
  and `SHA256SUMS`, with GitHub build provenance attestations.
- CI builds the image (which shares the build stage with the bundle), checks that it boots
  as uid 65532, and runs shellcheck on the scripts.

## Consequences

- A default install is the panel, Caddy and the agent: no container runtime.
- Container features (builds, apps, databases, previews) need Docker on that server; the
  agent refuses those jobs until it is on.
- Updates copy SQLite only; Postgres installs back up their database themselves.
- Not yet: native (non-Docker) runtimes for sites and apps, per-user isolation, Docker
  Compose apps, Terraform registry GPG signing, an update page in the panel, the docs site,
  `llms.txt` and open-core editions.
