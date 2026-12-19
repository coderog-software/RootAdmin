# Installing and updating RootAdmin

## One-line install

```sh
curl -fsSL https://github.com/coderog-software/RootAdmin/releases/latest/download/install.sh \
  | sudo sh -s -- --domain panel.example.com --email you@example.com
```

| Option | Meaning |
| --- | --- |
| `--domain` | The panel's address (required). Point its DNS records at the server first |
| `--email` | Contact for Let's Encrypt (optional) |
| `--channel` | `stable` (default) or `beta` |
| `--version` | A specific release, e.g. `0.2.0` |

Supported: Debian 12 and 13, Ubuntu 22.04 and 24.04, on amd64 or arm64, with systemd.
Open ports 80 and 443. Run it again at any time: keys, data and the owner are kept.

What it sets up:

| Part | How it runs |
| --- | --- |
| Docker | The distribution's `docker.io` package (no extra package repository) |
| Caddy | Container `caddy:2.11` pinned by digest, host network, only `NET_BIND_SERVICE`. Admin API on 127.0.0.1:2019 |
| Panel | Container `ghcr.io/coderog-software/rootadmin-panel`, pinned by digest. Distroless (no shell), uid 65532, read-only root, no capabilities, `no-new-privileges`, on 127.0.0.1:3333 only |
| Agent | `/usr/local/bin/rootadmin-agent` (checked against `SHA256SUMS`), enrolled to the panel over loopback, with builds and the edge turned on |

Files:

| Path | What it holds |
| --- | --- |
| `/etc/rootadmin/panel.env` | `APP_KEY`, `APP_URL`, `SETUP_TOKEN` (mode 0600). **Keep a copy of `APP_KEY`**: secrets and backups cannot be read without it |
| `/etc/rootadmin/release` | Installed version, channel and image digests |
| `/etc/rootadmin/agent.json` | Agent settings; `edge.local_routes` keeps the panel's domain in Caddy |
| `/etc/rootadmin/setup-link` | The one-time owner setup link |
| `/var/lib/rootadmin/panel` | Panel database, uploads and panel backups |
| `/var/lib/rootadmin/backups` | Database copies taken by `rootadmin-update` |

Services: `rootadmin-caddy`, `rootadmin-panel` and `rootadmin-agent` (see `journalctl -u <name>`).

### The setup link

The installer sets `SETUP_TOKEN`, so `/setup` only creates the owner when opened with the
printed link. Anyone else who finds the new panel first sees a locked page. Read the link
again with `sudo cat /etc/rootadmin/setup-link`.

## Updates and channels

```sh
sudo rootadmin-update                  # newest release of your channel
sudo rootadmin-update --check          # only tell me (exit code 10 when there is one)
sudo rootadmin-update --channel beta   # switch to beta and update
sudo rootadmin-update --version 0.2.0  # a specific release, also to go back
```

`stable` follows tags like `v0.2.0`, `beta` also takes `v0.3.0-beta.1`. An update
downloads the agent and checks it against `SHA256SUMS`, pulls the new panel image, stops
the panel to copy its SQLite database to `/var/lib/rootadmin/backups`, then starts the new
version. If the panel does not answer within three minutes, it puts back the database, the
old image and the old agent. With Postgres (`DB_CONNECTION=pg`), back the database up
yourself before updating.

## Verify a release

Every release has build provenance from GitHub Actions:

```sh
gh attestation verify rootadmin-agent_0.2.0_linux_amd64 --repo coderog-software/RootAdmin
gh attestation verify oci://ghcr.io/coderog-software/rootadmin-panel:0.2.0 --repo coderog-software/RootAdmin
```

## Mirrors

Without internet access, serve the release files and the image yourself and set
`ROOTADMIN_DOWNLOAD_BASE` (https, laid out as `<base>/v<version>/<file>`) and
`ROOTADMIN_IMAGE_REPO` before running the installer or `rootadmin-update` with `--version`.

## Publishing a release (maintainers)

Push a tag `vX.Y.Z` (stable) or `vX.Y.Z-beta.N` (beta). The Release workflow builds the
multi-arch panel image (with SBOM and provenance), the agent for linux amd64/arm64, the
Terraform provider in registry layout, the installer and updater, and `SHA256SUMS`, then
creates the GitHub release. Registry signing of the Terraform provider (GPG) is not set up
yet.
