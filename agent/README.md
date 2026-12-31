# rootadmin-agent

A single static Go binary (about 6 MB) that runs on each managed server.

- **Outbound only.** It dials the panel over HTTPS; it never listens on a port.
- **Standard library only.** No third-party Go modules, so the supply chain stays small.
- **No shell, fixed actions.** Each job kind maps to one exact program and argument list
  (`systemctl is-active -- <unit>`, `systemctl restart -- <unit>`). Unknown kinds are refused.
- **Local allow-list wins.** A service can only be restarted if it is listed in
  `allowed_services` in the agent's own config, whatever the panel asks.
- **Refuses unsafe files.** Config writable by others, credentials readable by others,
  unknown fields or non-HTTPS panel URLs (except localhost) are rejected.

## Install and enroll

In the panel, open **Servers**, add a server and run the command it shows on the server (Debian
12/13, Ubuntu 22.04/24.04/26.04). It installs the agent as a service and connects it: see
[Add another server](../docs/install.md#add-another-server).

On other Linux systems, download `rootadmin-agent_<version>_linux_<arch>` from the release, check
it against `SHA256SUMS`, put it in `/usr/local/bin/rootadmin-agent` and use the address and code
from the panel's command (the code works once and expires in 24 hours):

```bash
sudo rootadmin-agent enroll --url https://panel.example.com --code rae_...
sudo rootadmin-agent run
```

`enroll` writes `/etc/rootadmin/agent.json` (mode 0600) and the credential to
`/var/lib/rootadmin/credentials.json` (mode 0600, directory 0700). Add the services the
panel may restart:

```json
{
  "control_plane_url": "https://panel.example.com",
  "data_dir": "/var/lib/rootadmin",
  "allowed_services": ["nginx", "postgresql"]
}
```

Run it as a service (`/etc/systemd/system/rootadmin-agent.service`), then
`sudo systemctl enable --now rootadmin-agent`:

```ini
[Unit]
Description=RootAdmin agent
After=network-online.target
Wants=network-online.target

[Service]
ExecStart=/usr/local/bin/rootadmin-agent run
Restart=always
RestartSec=5

[Install]
WantedBy=multi-user.target
```

### Updates

The agent moves to the panel's version when the panel asks. The panel only names a version:
the agent downloads that official release from GitHub, checks it against the signed `SHA256SUMS`, refuses
anything that is not newer, and tries the new binary on this server's configuration
(`rootadmin-agent check`) before it replaces itself. If the new version does not reach the
panel within five minutes, or keeps crashing, the previous binary comes back.

This needs the service above (`Restart=always`); without it, or with a 0.1.0-beta.1 agent,
replace the binary by hand once. On the panel's own server `rootadmin-update` does it.

```json
"updates": { "disabled": true }
```

turns it off; `"download_base": "https://mirror.example.com/rootadmin"` uses a mirror laid out
as `<base>/v<version>/<file>`.

### Domains (optional)

To let the panel route domains to apps on this server with automatic HTTPS, install
[Caddy](https://caddyserver.com/docs/install), run it with its API config
(`systemctl enable --now caddy-api`, which uses `caddy run --resume`) and add:

```json
"edge": { "caddy_admin_url": "unix:///run/caddy/admin.sock" }
```

with `"admin": {"listen": "unix//run/caddy/admin.sock|0600"}` in Caddy's configuration. The admin
API has no password: on a port (`http://127.0.0.1:2019` also works) every program on the server,
native apps included, can change every site. On servers set up by `install.sh` the agent moves it
to a socket by itself. The agent manages one Caddy server named `rootadmin`
on `:443` and leaves everything else in the Caddy config alone. Upstreams may only be
on this machine or a private network. `tls_addr` (default `127.0.0.1:443`) is where the
agent checks the certificate Caddy serves.

With the edge on, Caddy also streams its access log to the agent on
`127.0.0.1:2021` (`"access_log_addr"` in `edge`, loopback only, `"off"` to disable).
The agent turns it into per-minute request counts and privacy-first analytics (no IP
addresses, query strings or cookies; see ADR 0014) and sends only those to the panel.

### Backups

With builds enabled, the agent can back up and restore add-on databases and storage
buckets (module M12).
Backups are encrypted before they leave the server. Local backups are stored under
`<data_dir>/backups/store`. To decrypt a backup without the panel:

```sh
rootadmin-agent decrypt-backup --key-file key.txt < backup.rab | gunzip > dump
```

### Builds (optional)

To let the panel build projects from Git on this server, install Git and Docker, then add:

```json
"builds": { "enabled": true }
```

The agent clones into `<data_dir>/builds` (or `builds.work_dir`), runs `docker build`, and
removes the checkout afterwards. One build runs at a time. The same switch allows
deployments: containers named `ra-*`, published on `127.0.0.1` ports 20000-29999. Images are tagged
`rootadmin/<project>:<build number>` and `:<commit>`.

After each build the agent lists what it contains, for vulnerability checks in the panel:
app packages from the lockfiles in the checkout (npm, Yarn, pnpm, Composer, pip, Poetry, uv,
Pipfile, Cargo, Go modules, Bundler) and OS packages from the image's package database
(Debian, Ubuntu, Alpine). It reads files only: the image is opened with `docker create`
(no network, never started) and `docker cp`, then removed. Nothing is sent anywhere but the
panel.

### Firewall (optional)

The panel can always scan this server (`security.scan`: `sshd -T`, the last 24 hours of
sshd logs, `apt-get -s upgrade` and `ufw status`; it changes nothing). To let it manage
ufw rules as well, install ufw and add:

```json
"firewall": { "enabled": true }
```

The agent only touches rules commented `rootadmin`. It first allows every port sshd
listens on (comment `rootadmin-ssh`, never removed), refuses rules that would deny SSH
from everywhere, then sets incoming traffic to deny by default and turns ufw on.

### Scale to zero

With `edge` set, the agent also serves a small "Starting…" page on loopback
(`edge.wake_addr`, default `127.0.0.1:2022`; `"off"` turns it off). Caddy sends hostnames
of sleeping projects there, and the first request asks the panel to start the project
again. Scale to zero also needs the access log (on by default).

### Several servers per project (optional)

To let the panel join this server to the WireGuard mesh, run the private image registry on
it and run copies of projects from other servers, install `wireguard-tools` and add:

```json
"fleet": { "enabled": true }
```

Open the WireGuard UDP port (default 51888) between your servers. The agent creates the
interface `ra-mesh`, keeps its WireGuard and registry keys in `<data_dir>/fleet` (mode
0600) and writes registry certificates to `/etc/docker/certs.d/`. With fleet but not
builds, it only runs containers published on its mesh address.

If the panel disconnects the server, the credential stops working and the agent exits;
use **Re-enroll** on its page in the panel and run the new command.

### Domains the server always serves

`edge.local_routes` lists domains that always go to a loopback port, whatever the panel
sends. The installer uses it for the panel's own address; a panel route for the same host
is ignored.

```json
"edge": {
  "caddy_admin_url": "unix:///run/rootadmin-caddy/admin.sock",
  "local_routes": [{"host": "panel.example.com", "upstream": "127.0.0.1:3333"}]
}
```

### Native projects (no Docker)

With `native.enabled`, projects build and run without Docker:

- **Static sites** (an `index.html`, or a Vite, Astro, Vue CLI or Create React App build)
  are served by Caddy from `<sites_dir>/<project>/public/<build>`. No process runs.
- **Node apps** (Next.js, Nuxt, or any `start` script) run as a systemd service
  `ra-<project>-<env>-<n>` under the project's own system user `ra-<project>`, on a
  loopback port, with Node.js 24 that the agent installs once (checked against
  nodejs.org's sha256) under `/opt/rootadmin/runtimes`. The service is sandboxed
  (`ProtectSystem=strict`, no capabilities, private `/tmp`, memory and CPU limits from the
  project); it can write only `<sites_dir>/<project>/data`.
- **PHP apps** (`composer.json`, `index.php` or `public/index.php`; Laravel when
  `artisan` exists) run as their own PHP-FPM master and pool, a systemd service under the
  project's user like Node apps, listening on a loopback port. Caddy serves the web root
  (`public/` when present) from a root-owned copy and sends PHP requests over FastCGI. PHP,
  common extensions and Composer come from the distribution (`apt-get`) on the first PHP
  build; the distribution's shared `php-fpm` service is turned off. Laravel's `storage/`
  lives in `<sites_dir>/<project>/data/storage` and survives deploys.
- **Python apps** (`requirements.txt` or `pyproject.toml`) get a virtual environment in
  the release and run their `Procfile` `web:` command, Django under Gunicorn, or a
  FastAPI/Starlette (Uvicorn) or Flask (Gunicorn) app found in `main.py` or `app.py`, on a
  loopback port. Python comes from the distribution; a pinned Gunicorn or Uvicorn is added
  when the requirements name no server.
- **Hosting customers**: jobs that carry a `tenant` run in the customer's slice
  `ra-tenant-<id>.slice` (memory, CPU and process caps from the package), for native
  units (`Slice=`), `systemd-run --slice` and Docker (`--cgroup-parent`). With
  `tenant.network`, the customer's containers and add-ons join `ra-net-<id>` instead of
  the shared `rootadmin` network.
- **Workers** run as services like apps, without a port, and restart always. **Cron
  jobs** run in a transient systemd unit with the same sandbox and the job's timeout;
  their environment goes through a root-only file, never the command line. `node`, `npm`
  and `npx` are the agent's Node.js, `./path` is inside the release, other names come
  from `/usr/bin` or `/bin`.
- **Builds** (`npm ci`, `composer install`, the build script) run as that user in a transient systemd unit with
  a read-only system and a memory cap; only the release folder and the npm cache are
  writable.

Projects choose Automatic (native when possible, Docker when the project needs it and
Docker is on), Native or Docker.

```json
"native": {"enabled": true, "sites_dir": "/var/lib/rootadmin/sites"}
```

### Mail server

With `mail.manage` (and `edge`), the panel may run a mail server here: Stalwart, an
unmodified release checked against a sha256 in the agent, as the service `rootadmin-mail`.

```json
"mail": {"manage": true, "download_base": "https://mirror.example.com/stalwart"}
```

- `mail.install` sets it up or updates it, and goes back to the old version when the new one
  does not start. The first start uses the engine's setup mode with a one-time login, and
  systemd drops all traffic to it that is not from this machine.
- `mail.apply` brings one domain in line: its mailboxes, aliases and DKIM key. A mailbox that
  is missing from the job stays; only ids listed in `remove` are deleted. Passwords are only
  taken as scrypt hashes.
- The management API listens on 127.0.0.1:2025 with a random login in
  `<data_dir>/mail.json` (0600). Public ports are 25, 465, 587, 993 and 995.
- The certificate comes from Caddy's storage (`caddy_dir`, default
  `/var/lib/rootadmin/caddy/caddy`) and is checked every 10 minutes.

- Webmail is Bulwark Lite, an unmodified release of static files checked against a sha256 and
  served by Caddy on the mail server's name. `webmail_base` names another place to download
  it from. Caddy only passes on what webmail needs, and the engine's admin login works from
  this machine only.
- The engine reports each sign-in and delivery to 127.0.0.1:2023 in signed messages. The
  agent counts them per mailbox, turns a mailbox off when it sends too much or is refused too
  often, signs it out, and tells the panel. It works while the panel is away.
- `mail.queue` and `mail.queue.set` show and change waiting mail: senders and receivers only.

Two tests drive the real engine. They need root and free mail ports:
`ROOTADMIN_TEST_STALWART=/path/to/stalwart-x86_64-unknown-linux-gnu.tar.gz ROOTADMIN_TEST_WEBMAIL=/path/to/bulwark-lite-1.26.1.zip go test ./internal/mail`

### Compose projects (Docker)

A `build.run` job with engine `compose` runs the repository's own compose file
(`composeFile`, or `compose.yaml` and the usual names; `composeService` is the web
service). The agent never runs the file as written:

1. The raw file may not use `env_file`, `include`, `extends`, `secrets`, `configs` or
   `label_file` (they read other files on the server), and may not be a link out of the
   repository.
2. `docker compose config` normalizes it with an empty environment and `--env-file
   /dev/null`, and the result is checked against an allow-list: no `privileged`, `cap_add`,
   `devices`, `network_mode`, `pid`, `ipc`, `security_opt`, `sysctls` or `volumes_from`;
   only named volumes and tmpfs (no host folders); build contexts and Dockerfiles inside the
   repository after following links (no remote Git contexts, `additional_contexts` or build
   secrets); volumes without drivers or external names.
3. Services with `build:` are built as `rootadmin/<project>-<service>:<build>`; the others
   are pulled and pinned by digest. Builds run in the customer's slice. The checkout is then deleted: the record under
   `<data_dir>/compose/records` is all a deploy needs.

`container.run` with such a build writes the stack to `<data_dir>/compose/run/<name>.json`
(root only, it holds the environment) and starts it with `docker compose up --no-build`.
Every service gets the project's environment, memory and CPU limits, `pids_limit` 512,
`no-new-privileges` and the customer's slice as `cgroup_parent`; published ports are
dropped and only the web service is published, on `127.0.0.1:<port>`. The web service
also joins the add-on network (`rootadmin` or the customer's `ra-net-<id>`). Volumes are
`ra-vol-<project>-<volume>`, created by the agent and kept when a stack is removed.
`container.remove` and `container.logs` run `docker compose down` and `logs`. Each built
service is a `docker build` with the customer's slice as `--cgroup-parent`.
`project.volumes.remove` (sent when a project is deleted with its data) removes the
project's `ra-vol-<project>-` volumes.

### Docker on demand (optional)

Docker is not needed for the agent itself. With `docker.manage`, an admin can install it
from the panel (operation `server.docker.install`): the agent installs the distribution's
`docker.io` and its Compose plugin (`docker-compose-v2` on Ubuntu, `docker-compose` on
Debian), starts it, sets `builds.enabled` in this file and restarts (systemd brings it
back). The installer sets it; leave it out to manage Docker yourself.

```json
"docker": {"manage": true}
```

### Several panels (optional)

If you run more than one panel process on a shared Postgres, list the others:

```json
"fallback_urls": ["https://panel-2.example.com"]
```

When a panel cannot be reached or answers 502, 503 or 504, the agent tries the next one
and stays with it. With mutual TLS, the panels' `AGENT_MTLS_URL` lists the same set.

## How it talks to the panel

| Call | Purpose |
| --- | --- |
| `POST /agent/v1/enroll` | Trade the one-time code for this server's credential |
| `POST /agent/v1/heartbeat` | Facts and metrics every 30 s |
| `GET /agent/v1/jobs` | Long-poll (25 s) for work |
| `POST /agent/v1/jobs/:id` | Report a job's result |

Job kinds: `ping`, `service.status`, `service.restart` (allow-listed units only),
`edge.apply` and `edge.status` (only when `edge` is configured), `build.run`,
`container.run`, `container.once`, `container.remove`, `container.logs`, `addon.run` and `addon.remove` (only when `builds.enabled`), `security.scan`, `firewall.apply` (only when `firewall.enabled`), `edge.bans`, and `mesh.init`, `mesh.apply`, `mesh.status`, `fleet.key`, `registry.trust`, `registry.run`, `image.push`, `image.pull` (only when `fleet.enabled`). Domains in `edge.apply` may carry `protect` settings (allow and deny lists, blocked paths, body limit, security headers, rate limit); rate limits need the access log and are enforced from it in memory. Add-ons (databases, Redis/Valkey, S3 storage) come from a fixed table in `internal/addon` and join the private `rootadmin` network; `go test -tags docker ./internal/addon/` runs every kind against a real Docker daemon. Build output streams to the panel through `POST /agent/v1/jobs/:id/log`. Heartbeats carry CPU % and, with `builds.enabled`, CPU and memory for each managed container.

## Develop

```bash
go test -race ./...
go build -trimpath -ldflags="-s -w -X main.version=v0.1.0" -o rootadmin-agent ./cmd/rootadmin-agent
```
