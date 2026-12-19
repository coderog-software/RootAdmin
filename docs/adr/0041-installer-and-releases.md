# 0041. One-line installer, panel image and update channels

Date: 2026-12-19
Status: Proposed

## Context

M19 (Distribution) asks for a one-line self-host installer and update channels. Until now
RootAdmin had no release artifacts: the panel ran from source and the agent had to be built
by hand. The project rule is secure and lightweight.

## Decision

- **Panel image.** `apps/panel/Dockerfile` builds on `node:24-bookworm-slim` and runs on
  `gcr.io/distroless/nodejs24-debian12:nonroot`, both pinned by digest. No shell or package
  manager, uid 65532, code owned by root; only `tmp/` (database, uploads, backups) is
  writable. Build and test tools that Adonis packages list as dependencies are removed from
  the runtime. The entrypoint (Node) checks `APP_KEY` and `APP_URL`, runs migrations and
  starts the server; `ace <command>` runs one-off commands.
- **Installer.** `scripts/install.sh` (POSIX sh) for Debian 12/13 and Ubuntu 22.04/24.04
  installs the distribution's `docker.io`, a pinned Caddy container, the panel container
  (read-only, no capabilities, loopback port) and the agent (checksum-verified). Three
  systemd units. The local agent enrolls over loopback with a code from the new
  `ace server:add` command.
- **Panel's own domain.** The agent's new `edge.local_routes` (loopback upstreams only) are
  added to every route set and win over panel routes for the same host, so the panel cannot
  move or drop the address it is reached on. The installer seeds Caddy with the same route.
- **Setup link.** New `SETUP_TOKEN`: when set, `/setup` creates the owner only with the
  token (compared in constant time). The installer sets it and prints the link.
- **Channels and updates.** Tags `vX.Y.Z` are stable, `vX.Y.Z-beta.N` beta (GitHub
  pre-releases). `rootadmin-update` stops the panel, copies the SQLite database, switches
  image digest and agent, and rolls all three back if the panel does not answer.
- **Releases.** `.github/workflows/release.yml` publishes the multi-arch image to ghcr.io
  (version and channel tags, SBOM, provenance), the agent, the Terraform provider in
  registry layout, the scripts and `SHA256SUMS`, with GitHub build provenance attestations.
- CI builds the image and checks that it boots as uid 65532, and runs shellcheck.

## Consequences

- Servers need Docker for the panel; they needed it already for apps and add-ons.
- The panel image is about 400 MB (mostly Node and dependencies such as the Anthropic SDK).
- Updates copy SQLite only; Postgres installs back up their database themselves.
- Not yet: Terraform registry GPG signing, a panel page that shows available updates, the
  docs site, `llms.txt` and open-core editions (later M19 parts).
