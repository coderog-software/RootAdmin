# Security policy

RootAdmin controls servers with elevated privileges, so security comes before features.

## Reporting a vulnerability

Please **do not open a public issue**. Use GitHub's private vulnerability reporting
("Security" tab → "Report a vulnerability") on this repository. We aim to acknowledge
reports within 3 working days.

## Baseline controls in this codebase

- Strict Content-Security-Policy with per-request script nonces; framing denied.
- CSRF protection on all state-changing requests; session cookies `HttpOnly`,
  `SameSite=Strict`, `Secure` in production; session id rotated at sign-in.
- No public sign-up: a one-time setup page creates the owner, then closes.
- Rate limiting on sign-in and setup (5 per minute, then a 15-minute block).
- Passwords: 12 to 128 characters, hashed with scrypt.
- CORS disabled; no cross-origin API access by default.
- The server agent only makes outbound connections, refuses group- or world-writable
  config files and non-HTTPS control-plane URLs, and uses only the Go standard library.
- npm install scripts are blocked unless allow-listed (`allowScripts` in `package.json`);
  dependencies are pinned through the lockfile and audited in CI.
- Roles (owner, admin, member, viewer) checked on the server for every admin action;
  nobody can grant a role above their own and the last owner cannot be removed.
- Two-factor sign-in with authenticator apps (RFC 6238, built on `node:crypto`): secrets
  encrypted with `APP_KEY`, codes cannot be replayed, recovery codes hashed and single-use.
- API tokens and AI agent tokens are stored as hashes, carry explicit scopes capped by the
  owner's role, expire, and stop working when the owner or agent is disabled.
- AI agents are separate principals that can never sign in to the web UI.
- Invite links are single-use, expire after 7 days, are stored as SHA-256 hashes, and are
  built from `APP_URL` (never the request's Host header).
- Every change runs as a typed operation (module M3): input is validated, the requester's
  role and token scope are checked, and high-risk requests by AI agents (and every
  critical request) wait for a human admin who is not the requester.
- Sensitive operation inputs are encrypted at rest with `APP_KEY` and never shown in the UI,
  API or audit trail.
- The audit trail is append-only and hash-chained (SHA-256 over each event plus the previous
  hash; a unique `prev_hash` stops forks). "Verify chain" recomputes every hash and reports
  the first edited or deleted event. Removing events from the end of the chain is not
  detectable from the chain alone; exporting the head hash elsewhere is planned (M11/M15).
- Sign-ins (successful and failed), two-factor changes, password changes, tokens, invites,
  role changes, agents and every operation step are audited with actor, channel and IP.
- Server agents (module M4) enroll with a one-time code (SHA-256 stored, 24-hour expiry,
  10 attempts per minute per IP) and then use their own credential (hashed, compared in
  constant time), separate from user and AI-agent tokens. Disconnecting a server revokes it.
- Agents run only fixed job kinds with no shell, re-validate every argument, and only
  restart services on their local `allowed_services` list. A job can only be answered by
  the server it was sent to, and only once.
- The MCP server (module M5) needs an API token, refuses foreign `Origin` headers, keeps no
  sessions, and runs every tool through the operation engine, so scopes, roles, approvals
  and the audit trail apply exactly as in the UI. It is implemented without the MCP SDK to
  avoid its dependency tree.
- The CLI reads tokens without echoing them, stores them with mode 0600, refuses
  non-HTTPS panel URLs (except localhost) and has no dependencies.
- Domains (module M6) are served by Caddy. The agent talks to Caddy only through its
  admin API, a socket only root and Caddy can open (a loopback port is accepted for a Caddy
  you run yourself, enforced in `agent.json` validation), changes only its own
  `rootadmin` server, and writes with `If-Match` so concurrent edits are not lost.
  Upstreams must be loopback or private IPv4, checked by the panel and again by the agent,
  so a domain can never proxy to the internet. Detaching a domain is high risk.
- Builds (module M7) are opt-in per agent and run in `docker build` on that server. Git runs
  without a shell, over https only, with the access token passed in the environment (not
  argv or URLs) and redacted from logs. Generated images exclude `.git` and `.env` files.
  Server job arguments are encrypted at rest. Push webhooks need a per-project secret
  (HMAC-SHA256 for GitHub and Gitea, token for GitLab), compared in constant time, and are
  rate limited; a bad signature and an unknown project get the same answer.
- Deployments (module M8) publish containers on loopback only; Caddy is the only public
  entry point. A new container must pass a health check before it gets traffic. Environment
  variables are encrypted at rest, reach Docker through a short-lived mode-0600 env file
  (not the command line), and their values are never sent to the browser. Containers run
  with `no-new-privileges`, and the agent only manages containers it created (`ra-*`).
- Runtimes (module M9): every app container gets a pids limit and optional memory and CPU
  limits. Worker and cron commands are argv lists split without a shell (no globbing,
  pipes or variable expansion). Health checks only call loopback, follow no redirects and
  use no proxy. Cron runs are operations, recorded in the audit trail.
- Fleet (module M16): servers reach each other over a WireGuard mesh run by the agent;
  WireGuard private keys are made on each server and never leave it, and each peer may only
  use its own /32. The private image registry listens only on its mesh address, with TLS 1.3
  and a client certificate from the panel's CA required for every request; agents make their
  own keys and the panel only signs public keys. The CA key is encrypted with APP_KEY.
- Hosting customers (module M17): customer records hold contact details, so pages and
  scopes are admin-only. Filing a project or add-on under a customer is checked when the
  request is made (admin role, `customers:write` for tokens). Add-ons link only to projects of
  the same customer. A suspended customer's sites get a fixed page from Caddy and never reach
  the app; nothing of theirs can build, deploy, wake or run cron until unsuspended.
- Customer sign-in (module M17): customer people reach only the portal, their profile and
  security settings, and a fixed allow-list of operations on their own customer's projects and
  add-ons (every id checked; others answer "Not found"). They can't use API tokens, MCP, SSO or
  the copilot, and their projects never resolve the provider's shared secrets. A test walks
  every route in the router as a customer, so new routes are closed to them by default.
- Resellers (module M17): reseller people get the same default-deny gate as customers, and an
  allow-list of operations on their own packages, customers and projects (ownership checked
  through the customer; the reseller id is set by the panel, never taken from input). They
  create projects only on servers assigned to them, from repositories on public addresses,
  and set only domains they proved with a DNS TXT record. Brand logos are PNG, JPEG or WebP
  (no SVG), at most 64 KB, checked by content, and served with `nosniff` and a `default-src
  'none'` policy. See ADR 0032.
- Docker Compose projects (module M19): a repository's compose file is normalized by
  `docker compose config` with an empty environment, then checked against an allow-list
  before anything runs (no privileged services, capabilities, devices, host namespaces,
  host folders or the Docker socket, no files read from outside the repository, build
  contexts inside the repository after following links). The agent rewrites the stack:
  `no-new-privileges`, a process limit, the customer's slice, the project's limits, and
  only the web service published on loopback.
- Billing systems (module M17, WHMCS): billing operations need an admin token with
  `customers:write` and reach only the provider's own accounts by reference. An email that
  already signs in anywhere is refused, so billing can't take over a staff account.
  Termination never deletes data. Sign-in links work once, within 60 seconds, only for a
  customer's or reseller's person; only their hash is stored, a POST is needed to use one,
  and two-factor still applies. The WHMCS module verifies TLS and masks the token,
  passwords and links in its log. See ADR 0033.
- Template catalogue (module M18): the list of templates is built into the panel (no remote
  index). Starters live in this repository's `templates/` folder with lockfiles and no
  secrets; generated values such as Laravel's `APP_KEY` are fresh per project and stored
  encrypted. Deploying a template applies the same role, scope and customer-limit checks as
  creating the project and add-ons by hand. See ADR 0034.
- Catalogue apps (module M18): the panel can only name an app on the agent's allow-list; the
  agent picks the image itself, mounts only named volumes at the paths listed for that app,
  and refuses custom commands. Images follow a major tag and are pulled on each deploy. The
  first visitor of a new app creates its admin account, so set a domain and finish setup
  right away. See ADR 0035.
- Imports (module M18): the Vercel or Netlify token is used only for the request it comes
  with; it is encrypted in the operation's stored input like any sensitive field and sent
  only to the provider. Results list variable names, never values. Values the provider
  hides are not guessed: they are listed for the person to set. See ADR 0036.
- cPanel import (module M18): uploads are stored mode 0600 under `tmp/imports`, expire after
  a day and are deleted after the import. Only the agent of the chosen server can download
  one, only while it is being imported, and it checks the sha256. Only the chosen document
  roots and dumps are used: links, devices and set-id bits are dropped, files go into a new
  volume through a container with no network, and DEFINER clauses are removed from dumps.
  See ADR 0037.
- cPanel fetch (module M18): the cPanel token is used only for that fetch, only towards the
  host given (public addresses only) and is encrypted in the stored input. The download uses
  FTPS with certificate checks on both connections, never plain FTP, through a temporary FTP
  account limited to a folder holding only the backup; the account, its folder and the backup
  are always deleted from cPanel afterwards. See ADR 0038.
- cPanel backup from a link (module M18): only https links without credentials are fetched,
  only from public addresses (checked at connect time, again on every redirect, at most 3),
  with a size cap; no cookies or auth are sent, errors never repeat the link, and the link is
  kept encrypted in the stored input.
- Plugins (module M18): no plugin code runs in the panel. A plugin is an outside service
  called with HMAC-signed requests (timestamp, path and body; replays refused) and acts on
  RootAdmin only as its own AI-agent user with member-level scopes shown before install.
  Pairing uses a one-time setup code; the token and signing secret go straight to the plugin.
  A changed manifest waits for an admin, and more scopes need a fresh install. See ADR 0039.
- Terraform provider (module M18): a separate binary; the panel gains only read views that
  never return env values, git tokens, webhook secrets or add-on passwords. Every change is
  an operation, so roles, policies and approvals apply. The provider refuses plain http
  except to loopback. Terraform state holds the secrets you configure: encrypt it, or use
  `${secret:NAME}` references. See ADR 0040.
- Installer (module M19): the panel, Caddy and the agent run as systemd services. The panel
  runs as its own user with read-only code, `ProtectSystem=strict`, no capabilities and a
  loopback port; Caddy runs as its own user with only `NET_BIND_SERVICE`. Caddy is checked
  against its published sha512 and RootAdmin downloads against `SHA256SUMS`, which is
  signed with a key kept outside GitHub (ADR 0050); releases carry build provenance. `SETUP_TOKEN` keeps a fresh panel from being claimed by whoever finds it
  first. Docker is not installed by default; the agent installs it only for an admin
  operation and only when `docker.manage` is set. See ADR 0041.
- Native projects (module M19): each project runs as its own system user. Builds (`npm ci`
  and build scripts, which run the project's code) run in a transient systemd unit with a
  read-only system, no home folders and capped memory; apps run as sandboxed services
  (`ProtectSystem=strict`, empty capability set, `NoNewPrivileges`, private `/tmp`,
  `RestrictAddressFamilies`) that may write only their own data folder and listen on
  loopback, on their own port only: a small BPF program on each service's cgroup refuses the ports of
  the panel, the agent and other projects. A kernel that allows no BPF (some containers) runs
  the app without it, and its journal says so. The agent refuses access logs sent by a project's user. Static files
  are copied out of the release (no `.git`, `.env` or
  `node_modules`, no links that leave the copy), owned by root, and Caddy hides dot files. The Node.js runtime is pinned
  and checked against its sha256. See ADR 0042. PHP projects get their own PHP-FPM master
  and pool per copy (no shared PHP process), sandboxed the same way, listening on loopback;
  their environment comes from systemd, so secrets are not written to pool files. PHP comes
  from the distribution's signed packages. Caddy never serves `.php` or dot files as
  files. See ADR 0043. Workers and cron jobs of native projects run under the same sandbox
  as the project's user; a cron job's secrets reach it through a root-only environment
  file, not its command line (ADR 0044). Python apps run the same way from a per-release
  virtual environment; app servers added by RootAdmin are pinned versions (ADR 0045).
  Each hosting customer's processes (native apps, workers, builds, cron jobs, and Docker
  containers and add-ons) share one systemd slice capped at the package's memory, CPU
  and process totals (ADR 0046). Customers put in containers also get a Docker network of
  their own, so other customers' containers cannot reach their add-ons (ADR 0047).
- Several panels (module M16): with Postgres, set `DB_SSL=true` unless the database is on a
  private network; it checks the server certificate. Every panel needs the same APP_KEY, so
  treat each panel host as holding all secrets. Agents fail over only on network errors and
  502/503/504, never on an auth error, and every fallback URL is checked like the main one.
  Copies on other servers publish only on that server's mesh address. All fleet jobs need
  `"fleet": {"enabled": true}` in the agent config.
- Scale to zero (module M16): the agent's wake page listens on loopback only, answers only
  for hostnames the panel marked as sleeping, serves a fixed page with a strict
  Content-Security-Policy, and asks the panel to wake a hostname at most every 15 seconds;
  the panel runs at most one wake a minute per deployment. Sleep and wake are operations in
  the audit trail.
- Databases and storage (module M10) run on a private Docker network shared only with apps
  on the same server, and publish no host port at all. Images, ports and data paths come
  from a fixed table in the agent, not from the panel. Credentials are random, encrypted at
  rest and reach Docker through a mode-0600 env file. Showing them is admin-only and
  audited. Deleting an add-on needs an admin, and its data is kept unless the admin
  explicitly asks to delete it too.
- Monitoring (module M11): uptime checks and alert webhooks are outbound requests made by
  the panel, so they refuse private, loopback and link-local addresses (checked on every
  connection, so DNS rebinding cannot get around it), follow no redirects and cap response
  size. `MONITOR_ALLOW_PRIVATE=true` lifts this for deliberate internal monitoring. Alert
  channel URLs are encrypted at rest, and generic webhooks are signed with HMAC-SHA256.
  Container logs are fetched on demand, only for members and above, and every view is
  audited.
- Backups (module M12) are encrypted on the server before they are stored (AES-256-GCM in
  authenticated 64 KiB chunks, a per-file key derived with HKDF from the target's key), so
  a storage provider only sees ciphertext. Target keys and S3 secrets are encrypted with
  `APP_KEY`; revealing a key is admin-only and audited. Dumps run inside the add-on
  container with its own credentials, never on docker's command line. A restore is
  downloaded, decrypted and verified in full before it touches the database. Restores and
  deletions need an admin, so AI agents cannot restore. S3 endpoints must use https except
  for private IP addresses. Storage add-ons are read with their own keys at an address the
  agent looks up itself. Panel backups are admin-only and restored offline; they are
  useless without both the target key and `APP_KEY`, which must be kept off the server.
- Request analytics (module M11) collect no personal data: no cookies or scripts, no IP
  addresses (sampled requests keep only the /24 or /48 network), no query strings, and
  visitors are counted with a salted hash whose salt stays in agent memory and changes
  daily. Caddy sends its access log to the agent only over loopback, and the panel accepts
  stats only for domains on the sending server. Email alerts require TLS with certificate
  checks (STARTTLS or port 465) before any SMTP credential is sent, and strip line breaks
  from headers.
- The AI copilot (module M13) is off until an admin turns it on and is read-only: it can
  look things up and propose a change, and a proposal runs only when the person approves
  it, as that person. Tools never return secrets, logs are redacted (and can be withheld),
  the provider key is encrypted with `APP_KEY`, and a custom provider URL must be HTTPS or
  a private address. Conversations, page details and tool results are sent to the
  provider the admin chose. See ADR 0016.
- AI agent policies (module M14) are enforced in the operation engine for every channel:
  an allow-list of operations, the highest risk that runs without a person (critical
  always needs one), and a daily limit. Refusals are audited, policies change only
  through an admin operation, and MCP lists only the tools an agent may use. See ADR 0017.
- Runbooks (module M14) run each step as a normal operation request by their runs-as
  account (the admin who saved it or an AI agent, never another person), so roles,
  scopes, agent policies and approvals all apply. They cannot hold secrets or start other
  runbooks, and every step is checked when saved. See ADR 0018.
- Outside MCP tools (module M14) are reached only through the SSRF-guarded HTTP client
  (https, public addresses, no redirects, capped replies). Bearer tokens are encrypted.
  Tools start off; an admin approves each one, and a tool that changes afterwards is
  blocked until approved again. Every call is a high-risk operation, so agents wait for
  approval by default. Tool output is treated as untrusted data. See ADR 0019.
- Security scans (module M15) only read the server. Firewall management is off unless
  the agent's own config turns it on; the agent then only changes rules it tagged, always
  keeps every SSH port open (added before anything is removed) and refuses rules that
  would deny SSH from everywhere. See ADR 0020.
- Edge protection (module M15) uses only standard Caddy handlers: no plugins. Rate
  limits are counted from the access log in the agent's memory; client addresses stay
  on the server, and blocks expire on their own and are cleared when the agent
  restarts. See ADR 0021.
- The secrets vault (module M15) seals values with AES-256-GCM under VAULT_KEY (or a key
  derived from APP_KEY), bound to each secret and version. Values are write-only: no page,
  API, MCP or copilot tool returns them. They are filled into a container's environment
  only at deploy time, and masked in runtime logs and in logs sent to the copilot. Keep
  the vault key with your backups. See ADR 0022.
- Dependency and image checks (module M15) never run anything from a repository or an
  image: the agent reads lockfiles and the image's package database (the image is created
  stopped, without network, and removed). The panel sends only package names, versions and
  ecosystems to OSV.dev (or `OSV_API_URL`), and automatic checks are off until an admin
  turns them on. See ADR 0023.
- Single sign-on (module M15) uses the OIDC authorization code flow with PKCE, state and
  nonce, verified with Node's own crypto (no library): asymmetric signatures only, and
  issuer, audience, expiry and nonce checked. People are linked by provider subject, or once
  by a verified email; accounts are created only if an admin allows it, never as owner.
  Two-factor still applies after the provider. When SSO is required, owners keep a
  password way in. See ADR 0024.
- Agent mutual TLS (module M15), when `AGENT_MTLS_PORT` is set: agents connect to a
  separate TLS 1.3 listener with their own private key (never sent anywhere) and the panel
  and agent pin each other's public key, on top of the agent credential. There is no
  certificate authority. Agents switch over and renew on their own; admins can require
  it. See ADR 0025.
