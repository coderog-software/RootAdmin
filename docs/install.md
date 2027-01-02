# Installing and updating RootAdmin

RootAdmin installs natively, like a classic server panel: the panel, Caddy and the agent
run as systemd services. Docker is **optional** and not installed by default, so a fresh
server stays light. Add Docker when you want container apps, builds or databases, either at
install time or later from the panel.

## One-line install

```sh
curl -fsSL https://github.com/coderog-software/RootAdmin/releases/download/v0.1.0-beta.3/install.sh \
  | sudo sh -s -- --channel beta --domain panel.example.com --email you@example.com
```

This installs the newest beta. From the first stable release on, use
`https://github.com/coderog-software/RootAdmin/releases/latest/download/install.sh` without
`--channel beta`.

| Option | Meaning |
| --- | --- |
| `--domain` | The panel's address (required). Point its DNS records at the server first |
| `--email` | Contact for Let's Encrypt (optional) |
| `--channel` | `stable` (default) or `beta` |
| `--version` | A specific release, e.g. `0.2.0` |
| `--with-docker` | Also install Docker (the distribution's `docker.io`) |

Supported: Debian 12 and 13, Ubuntu 22.04, 24.04 and 26.04, on amd64 or arm64, with systemd.
Ports 80 and 443 must be open and free: the installer stops before changing anything if
another web server (nginx, Apache) already uses them. Run it again at any time: keys, data, the agent's identity and the
owner are kept.

To connect another server to a panel you already have, see
[Add another server](#add-another-server).

What it sets up:

| Part | How it runs |
| --- | --- |
| Panel | Service `rootadmin-panel`: bundled Node 24 under `/opt/rootadmin/current`, own system user `rootadmin`, on 127.0.0.1:3333 only. Code is owned by root and read-only; only `/var/lib/rootadmin/panel` is writable. systemd sandboxing (`ProtectSystem=strict`, `NoNewPrivileges`, no capabilities, private `/tmp`) |
| Caddy | Service `rootadmin-caddy`: Caddy 2.11.9 checked against its published sha512, own user `rootadmin-caddy`, only `CAP_NET_BIND_SERVICE`. Admin API on a socket only root and Caddy can open |
| Agent | Service `rootadmin-agent`: `/usr/local/bin/rootadmin-agent` (checked against the signed `SHA256SUMS`), enrolled to the panel over loopback |
| Docker | Not installed unless `--with-docker`, or until you install it from the panel |

Files:

| Path | What it holds |
| --- | --- |
| `/etc/rootadmin/panel.env` | `APP_KEY`, `APP_URL`, `SETUP_TOKEN` (root:rootadmin 0640). **Keep a copy of `APP_KEY`**: secrets and backups cannot be read without it |
| `/etc/rootadmin/panel.defaults` | Fixed settings (loopback address, SQLite file name) |
| `/etc/rootadmin/release` | Installed version and channel |
| `/etc/rootadmin/agent.json` | Agent settings; `edge.local_routes` keeps the panel's domain in Caddy |
| `/etc/rootadmin/setup-link` | The one-time owner setup link (root only) |
| `/opt/rootadmin/releases/<version>` | Panel releases; `current` points at the running one |
| `/var/lib/rootadmin/panel` | Panel database, uploads and panel backups |
| `/var/lib/rootadmin/agent` | Agent identity and working files |
| `/var/lib/rootadmin/sites` | Native projects: releases, static files, app data |
| `/var/lib/rootadmin/mail` | All mail and the mail server's settings, once email is on |
| `/opt/rootadmin/mail` | The mail server program (Stalwart), once email is on |
| `/opt/rootadmin/webmail` | The webmail site (Bulwark Lite), once webmail is on |
| `/opt/rootadmin/runtimes` | Language runtimes for native projects (Node.js) |
| `/etc/rootadmin/php` | PHP-FPM settings of native PHP projects (no secrets) |
| `/var/lib/rootadmin/backups` | Database copies taken by `rootadmin-update` |

Logs: `journalctl -u rootadmin-panel` (or `-caddy`, `-agent`).

### The setup link

The installer sets `SETUP_TOKEN`, so `/setup` only creates the owner when opened with the
printed link. Anyone else who finds the new panel first sees a locked page. Read the link
again with `sudo cat /etc/rootadmin/setup-link`.

### DNS records

RootAdmin shows the DNS records that sites and email need. Connect your DNS provider on the
**Connections** page, and it adds them for you: Cloudflare, Amazon Route 53, DigitalOcean,
Hetzner or Porkbun. Give it a token for only the domains it may change. A record that exists
with another value is never changed unless you press the button for it.

### Email (beta)

Email is off until an admin turns it on for a server, on the panel's **Email** page. That
installs the Stalwart mail server as `rootadmin-mail`, a sandboxed service with its own
user. Before you start:

- 2 GB of memory or more, and ports 25, 465, 587, 993 and 995 free and open in any firewall.
- Outgoing port 25 open. Many hosting providers block it until you ask.
- A name for the mail server, such as `mail.example.com`, with an A record to the server, and
  reverse DNS (PTR) from its address back to that name, set at the hosting provider.

Click the mail server's name on the Email page for webmail, sending limits, trusted and
refused senders, waiting mail, and sending through an SMTP service, for providers that keep
port 25 closed. Webmail needs ports 80 and 443 for the mail server's name. Add an alert for
**paused mailboxes** under Monitoring: a mailbox that suddenly sends a lot is turned off,
because its password was probably stolen.

RootAdmin backups do not include mail yet: use your provider's snapshots, or copy
`/var/lib/rootadmin/mail` while `rootadmin-mail` is stopped. Servers set up before this
version need `"mail": {"manage": true}` in `/etc/rootadmin/agent.json` and an agent restart;
running the installer again adds it.

### Sites and apps without Docker

A default install runs projects natively. Static sites (plain HTML, or a Vite, Astro, Vue or
React build) are served by Caddy straight from disk. Node.js apps (Next.js, Nuxt, Express,
any `start` script) run as sandboxed systemd services, each project as its own Linux user,
with Node.js 24 installed once by the agent. PHP and Laravel sites run on their own PHP-FPM
pool as the project's user, with PHP and Composer installed from the system's packages the
first time they are needed. Python apps (Django, FastAPI, Flask, or a `Procfile`) get a
virtual environment and run under Gunicorn or Uvicorn. Workers (a queue worker, for example) run as services too, and
cron jobs run as sandboxed one-off commands. Deploys are blue/green with a health check, as
with containers. Project files live in `/var/lib/rootadmin/sites/<project>`.

Each hosting customer's processes share one systemd slice capped at their package's memory,
CPU and process totals, whether they run natively or in containers. An admin can also put a
customer **in containers** (on the customer's page): its projects then build and run in
Docker, on a private network only that customer's containers and add-ons share.

Databases and catalogue apps need Docker for now. A project's **Runtime** setting picks Automatic (native when possible), Native, Docker, or **Docker Compose**.

### Docker Compose projects

With Docker on, a project can run its repository's own compose file (`compose.yaml` or
`docker-compose.yml` in its root directory, or a path you set). Pick **Docker Compose
file from the repository** as the runtime and name the service that gets web traffic
(not needed when there is one service, or one called `web`). RootAdmin checks the file
before anything runs and refuses privileged services, host folders, the Docker socket,
host networking, devices, extra capabilities, `env_file` and `include`. Services with a
`build:` section are built, others are pulled and pinned to what was pulled. Every service
gets the project's environment variables, its memory and CPU limits and the customer's
slice; only the web service is published, on a loopback port behind Caddy. Named volumes
keep their data across deploys (`ra-vol-<project>-<volume>`), so a stack runs one copy, in
production only, and a deploy stops the old stack before starting the new one. Deleting
a project stops it everywhere; its volumes stay unless you tick **Also delete its data
volumes**.

### Docker, later

On the server's page the panel shows whether Docker is on. When it is off, an admin can run
**Install Docker** (operation `server.docker.install`, high risk). The agent installs the
distribution's `docker.io` and its Compose plugin, starts it, turns on container work in its config and restarts.
Agents only do this when `agent.json` has `"docker": {"manage": true}`, which the installer
sets. Running the installer again with `--with-docker` does the same.

## Add another server

In the panel, open **Servers**, add a server and run the command it shows on that server:

```sh
curl -fsSL https://github.com/coderog-software/RootAdmin/releases/download/v<version>/install.sh \
  | sudo sh -s -- --version <version> --join https://panel.example.com --code rae_...
```

It installs the agent and Caddy as services, with the same checks as above, and connects the
server to the panel. The agent only dials out to the panel over HTTPS. The code works once and
for 24 hours; make a new one on the server's page.

| Option | Meaning |
| --- | --- |
| `--join`, `--code` | The panel's address and the server's one-time code |
| `--agent-only` | No Caddy: the panel watches the server but does not host sites on it. Use this when nginx or Apache keeps ports 80 and 443 |
| `--with-docker` | Also install Docker |
| `--email` | Contact for Let's Encrypt (optional) |

As on the panel's own server, an admin can later install Docker from the panel; set
`"docker": {"manage": false}` in `/etc/rootadmin/agent.json` to prevent that. A server whose
agent was set up by hand keeps its settings: the command only updates the agent and connects it.

## Updates and channels

### From the panel

**Settings, Updates** (admins) shows the installed version, newer releases with their notes,
and an **Update** button. The panel is away for about a minute; sites and apps keep running.
Admins also see a notice when a new version is out, and the alert event `panel.update` can
tell your alert channels.

The panel asks GitHub for the list of releases twice a day and sends nothing about itself.
Turn that off on the same page. It never updates itself without someone asking. Panels on
Postgres show the command instead of the button.

### From the command line

```sh
sudo rootadmin-update                    # newest release of your channel
sudo rootadmin-update --check            # only tell me (exit code 10 when there is one)
sudo rootadmin-update --channel beta     # switch to beta and update
sudo rootadmin-update --set-channel beta # only switch
sudo rootadmin-update --version 0.2.0    # a specific release, also to go back
```

Releases before 0.1.0-beta.6 were not signed. To go back to one, add `--unsigned`.

`stable` follows tags like `v0.2.0`, `beta` also takes `v0.3.0-beta.1`. Without `--version`
it never moves to an older release: after switching from beta to stable, the server waits
until stable is newer than what it runs.

An update downloads the new panel bundle and agent, checks them against `SHA256SUMS` and that
file's signature,
unpacks the panel next to the running one, stops the panel to copy its SQLite database to
`/var/lib/rootadmin/backups`, switches `current` and starts the new version. If anything
fails from there on, or the panel does not answer within three minutes, it puts back the
database, the old release and the old agent. The three newest releases are kept. With
Postgres (`DB_CONNECTION=pg`), back the database up yourself before updating. Progress and
the outcome are in `/etc/rootadmin/update-status`; the log of an update started from the
panel is in `journalctl -u rootadmin-update`.

### Agents on other servers

Agents follow the panel's version by themselves, a few servers at a time (switch it off in
**Settings, Updates**, or on one server with `"updates": {"disabled": true}` in its
`agent.json`). See the [agent's README](../agent/README.md#updates).

## Verify a release

Since 0.1.0-beta.6 every release's `SHA256SUMS` is signed with a key that is not on GitHub.
The installer, `rootadmin-update` and the agents refuse files that are not signed with it. To
check by hand, take a key from `RELEASE_KEYS` in `scripts/install.sh`:

```sh
{ echo "-----BEGIN PUBLIC KEY-----"; echo "$KEY" | fold -w 64; echo "-----END PUBLIC KEY-----"; } > key.pem
openssl dgst -sha256 -verify key.pem -signature SHA256SUMS.sig SHA256SUMS
```

The first install trusts the `install.sh` it runs, so download that over HTTPS from the
release page. From then on the server checks signatures itself.

Every release file has build provenance from GitHub Actions:

```sh
gh attestation verify rootadmin-panel_0.2.0_linux_amd64.tar.gz --repo coderog-software/RootAdmin
gh attestation verify rootadmin-agent_0.2.0_linux_amd64 --repo coderog-software/RootAdmin
```

## Container image (optional)

Each release also publishes `ghcr.io/coderog-software/rootadmin-panel` (distroless, uid
65532) for people who prefer to run the panel itself in a container. The installer does not
use it.

## Mirrors

Without internet access, serve the release files yourself and set
`ROOTADMIN_DOWNLOAD_BASE` (https, laid out as `<base>/v<version>/<file>`) and
`ROOTADMIN_CADDY_BASE` (Caddy's release layout) before running the installer or
`rootadmin-update` with `--version`. For updates started from the panel, set
`"updates": {"download_base": "https://mirror.example.com/rootadmin"}` in `agent.json` and
`UPDATE_API_URL` in `panel.env` (a copy of GitHub's releases list).

A mirror serves `SHA256SUMS.sig` too. If you build and sign releases yourself, set your public
key in `ROOTADMIN_RELEASE_KEYS` for the installer and `rootadmin-update`, and as
`"updates": {"release_keys": ["..."]}` in `agent.json` for updates started from the panel.

## Publishing a release (maintainers)

Add a `## X.Y.Z` section to `CHANGELOG.md` first: it becomes the release notes that panels
show. Then push a tag `vX.Y.Z` (stable) or `vX.Y.Z-beta.N` (beta). The Release workflow builds the
panel bundle (Node 24, production dependencies and the built panel) for linux amd64/arm64,
the agent, the optional panel image (with SBOM and provenance), the Terraform provider in
registry layout, the installer and updater, and `SHA256SUMS`, then installs the
last published release, upgrades it to the new files and rolls a broken one back
(`scripts/ci/upgrade-check.sh`), and creates the GitHub release as a **draft**.

Then sign and publish it on your own computer, in the clone where you made the tag:

```sh
sh scripts/sign-release.sh v0.2.0
```

It checks with GitHub that the Release workflow built the files from your tag's commit, signs
`SHA256SUMS`, checks the signature against the keys in that release, uploads it and publishes
the release. It needs `gh` (`brew install gh`, `gh auth login`) and the signing key
(`sh scripts/sign-release.sh key`, once). Until then no panel sees the release.

Registry signing of the Terraform provider (GPG) is not set up yet.
