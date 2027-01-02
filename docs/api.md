# RootAdmin API, MCP server and CLI

All three use **API tokens** (`ra_…`) created in the panel: personal tokens under
*Settings → API tokens*, or AI agent tokens under *AI agents*. A token carries explicit
scopes and can never do more than its owner's role. Every change goes through the
operation engine, so permissions, approvals and the audit trail are the same as in the UI.

## REST API (`/api/v1`)

Send `Authorization: Bearer <token>`.

| Method | Path | Scope | Notes |
| --- | --- | --- | --- |
| GET | `/me` | any | Who the token belongs to |
| GET | `/operations/catalog` | any | Operations this token may request, with JSON Schema inputs |
| POST | `/operations` | the operation's scope | `{ "name", "input" }`; optional `Idempotency-Key` header. 202 when created, 200 on replay, 409 if the key was used for a different request. `?wait=N` (seconds, max 30) answers once it finishes or needs a person |
| GET | `/operations` | `operations:read` | `?status=` and `?limit=` (max 100) |
| GET | `/operations/:id` | own, or `operations:read` | |
| POST | `/operations/:id/cancel` | requester or admin | Only while waiting |
| GET | `/servers`, `/servers/:id` | `servers:read` | Status and latest metrics |
| GET | `/projects`, `/projects/:id` | `projects:read` | Settings, env var names with `version` (never values), linked add-ons |
| GET | `/addons`, `/addons/:id` | `projects:read` | Kind, version, status, host and port (never passwords) |
| GET | `/domains/:hostname` | `servers:read` | Upstream, server and status |

## Git push webhooks (`/hooks/git/:projectId`)

Each project page shows its payload URL and secret. Send `push` events as JSON.

| Provider | How it is verified |
| --- | --- |
| GitHub | `X-Hub-Signature-256: sha256=<HMAC-SHA256 of the body>` |
| Gitea, Forgejo | `X-Gitea-Signature` / `X-Forgejo-Signature`: hex HMAC-SHA256 of the body |
| GitLab | `X-Gitlab-Token` equal to the secret |

A push to the project's branch returns `202` with the `project.build` operation id. Pings,
tags and other branches return `200`/`202` with `"action": "ignored"`. A bad signature or
unknown project returns `401`. Limited to 60 requests per minute per project and IP.

Project operations (`project.create`, `project.build`, `project.deploy`, `project.undeploy`,
`project.configure`, `project.env.set`, `project.env.unset`, `project.process.set`,
`project.process.remove`, `project.cron.set`, `project.cron.remove`, `project.cron.run`,
`project.delete`, `project.scale`) are in the
catalog like every other operation, so they also work from the CLI and MCP.

`project.scale` (`{projectId, replicas}`, member, `projects:write`, medium risk) sets how
many copies (1 to 10) of the web container production runs. The edge balances requests
over them (least connections, retries on another copy, passive health checks, and an
active check on the health path when one is set). It applies to the live deployment at
once: new copies pass their health check before they get traffic, and removed copies stop
getting traffic before they stop. Previews always run one copy.

Databases and storage (M10) use `addon.create`, `addon.restart`, `addon.link`,
`addon.unlink` and `addon.delete`, with the `databases:write` scope. Kinds: `postgres`
(18, 17, 16), `mysql` (8.4), `mariadb` (11.8), `redis` (8), `valkey` (8) and `s3`
(Garage 2.2). A linked project gets `DATABASE_URL`, `REDIS_URL` or `S3_ENDPOINT`,
`S3_REGION`, `S3_BUCKET`, `S3_ACCESS_KEY_ID` and `S3_SECRET_ACCESS_KEY`, optionally
prefixed (`CACHE_REDIS_URL`), from its next deploy. `addon.delete` needs an admin and keeps
the data volume unless `deleteData` is true.

A push to the production branch builds and, with auto-deploy on, deploys to production. A
push to another branch builds and deploys a preview when the project has a preview
domain. Deleting that branch stops its preview.

## MCP server (`/mcp`)

Streamable HTTP, stateless, JSON responses. It speaks the stateless **2026-07-28**
revision (`server/discover`, per-request `_meta`, `Mcp-Method`/`Mcp-Name` header checks)
and the initialize-based **2025-11-25**, **2025-06-18** and **2025-03-26** revisions.

- Every operation the token may run becomes a tool (`server.service.restart` →
  `server_service_restart`), with its input schema and annotations (read-only, destructive,
  idempotent).
- Extra read tools: `list_servers`, `list_operations`, `get_operation`.
- A tool call waits up to 25 seconds for the result. High-risk tools called by AI agents
  return a link and wait for a human admin's approval; check later with `get_operation`.
- Requests with a foreign `Origin` header are refused (DNS-rebinding protection).

```bash
claude mcp add --transport http rootadmin https://panel.example.com/mcp \
  --header "Authorization: Bearer ra_..."
```

## CLI (`packages/cli`)

Zero dependencies; Node 22 or newer.

```bash
rootadmin login --url https://panel.example.com   # token is read without echo
rootadmin servers
rootadmin catalog
rootadmin run server.service.status serverId=<id> service=nginx
rootadmin ops --status awaiting_approval
```

The login is saved to `~/.config/rootadmin/config.json` (mode 0600). `ROOTADMIN_URL` and
`ROOTADMIN_TOKEN` override it, for CI.

## Monitoring (M11)

Uptime checks and alerts are operations with the `monitoring:write` scope:
`monitor.check.set`, `monitor.check.remove`, `alert.channel.set`, `alert.channel.remove`
(both admin only), `alert.channel.test`, `alert.rule.set` and `alert.rule.remove`.
Channel kinds: `slack`, `discord`, `webhook` and `email` (the `url` input is then one
email address; the panel needs `SMTP_HOST` and `SMTP_FROM`). Rule events: `server.offline`, `server.cpu`, `server.memory`, `server.disk` (with a
`threshold` percent), `uptime.down`, `deploy.failed`, `cron.failed` and
`mail.paused`.

Generic webhook channels receive JSON
`{"event", "subject", "state": "firing" | "resolved" | "test", "message", "at"}` with the
headers `X-RootAdmin-Event` and `X-RootAdmin-Signature: sha256=<hex HMAC-SHA256 of the
body>`, keyed with the channel's signing key (shown to admins on the Monitoring page).

Request stats and analytics for a project are on its Traffic page
(`/projects/:id/traffic?hours=1|24|168|720`). They come from the agent's
`POST /agent/v1/traffic` (agent credential only), which takes
`{"buckets": [{host, minute, requests, s2xx, s3xx, s4xx, s5xx, bytes, totalMs, maxMs,
pageviews, visitors, paths, referrers, samples}]}`, at most 100 buckets per call.

## Backups (M12)

Operations with the `backups:write` scope: `backup.target.set`, `backup.target.remove`
(admin), `backup.target.test`, `backup.run`, `backup.schedule.set`,
`backup.schedule.remove`, `backup.restore` and `backup.delete` (admin), plus
`backup.panel.run`, `backup.panel.schedule.set` and `backup.panel.schedule.remove` (admin)
for the panel's own database. Targets are `s3` (any S3-compatible endpoint) or `local`
(the add-on's server disk, or the panel host for panel backups). Supported add-on kinds:
postgres, mysql, mariadb, redis, valkey and s3 (every object in the bucket). The alert
event `backup.failed` fires when a backup fails.

Backups are files in the RootAdmin backup format (see ADR 0015). To open one without the
panel, reveal the target's key on the Backups page and run
`rootadmin-agent decrypt-backup --key-file key.txt < backup.rab | gunzip > dump`, or on the
panel host `node ace backup:decrypt --in backup.rab --out dump --key-file key.txt`.

To restore the panel itself: stop it, decrypt the panel backup to `tmp/db.sqlite3`
(keep the old file aside), and start it again with the same `APP_KEY`.

## AI copilot (M13)

`copilot.settings.set` (admin, `team:admin`) takes `{enabled, provider: "anthropic" |
"openai", model?, baseUrl?, apiKey?, clearKey?, shareLogs?}`. The copilot itself is part
of the web UI (session sign-in), not the token API: `GET /copilot/state`,
`POST /copilot/chat` `{conversationId?, text, page?: {label, path}}`,
`GET|DELETE /copilot/conversations/:id`, and `POST /copilot/plans/:id/approve|reject`.
Approving a plan requests its operation as the signed-in person, so it appears in
Operations and the audit trail like any other request (audit action
`copilot.plan.approved`). AI agents already have the MCP server and do not need the
copilot.

## AI agent policies (M14)

`agent.policy.set` (admin, `team:admin`) takes `{agentId, operations: string[] | null,
autoRunMaxRisk: "none" | "low" | "medium" | "high", dailyLimit: number | null}`. The
engine applies it to every request the agent makes (REST, CLI or MCP): an operation not on
the allow-list, or past the daily limit, is refused with `403`/a tool error; one above
`autoRunMaxRisk` (and every critical one) is created as `awaiting_approval`. MCP
`tools/list` only lists what the policy allows. Admins approve or reject waiting requests
on the Approvals page or with `POST /operations/:id/approve|reject` in the web UI.

## Runbooks (M14)

`runbook.set` (admin, `team:admin`, high risk) takes `{runbookId?, name, description?,
runAsId, steps: [{operation, input}], trigger: "manual" | "schedule" | "alert",
schedule?, alertRuleId?, cooldownMinutes?, enabled}`. `runbook.remove` takes `{runbookId}`
and `runbook.run` takes `{runbookId}` and returns `{runId, status, error}`. Each step is
requested as the runs-as account, so its role, scopes and agent policy apply; inputs may
use `{{serverId}}`, `{{projectId}}`, `{{addonId}}`, `{{checkId}}`, `{{event}}`,
`{{subject}}` and `{{message}}`, filled from the alert that started the run.

## Outside tools over MCP (M14)

Admins connect outside MCP servers with `mcp.server.set` (`{serverId?, name, url,
token?, clearToken?, enabled}`), list their tools again with `mcp.server.refresh` and
remove them with `mcp.server.remove`. `mcp.tool.set` (`{serverId, tool, enabled}`)
turns one tool on, approving it exactly as it is described now. `mcp.tool.call`
(`{serverId, tool, arguments?}`, scope `tools:call`, high risk) calls it and returns
`{server, tool, text, structured?}`. A tool whose description or input changed since it
was turned on is refused until an admin approves it again. Over MCP, `list_outside_tools`
lists what may be called.

## Security centre (M15)

`server.security.scan` (`{serverId}`, member, `servers:read`) asks the agent for SSH
settings and logins, waiting package updates and the firewall state, and returns
`{score, critical, warnings, findings}`. New critical findings raise the alert event
`security.issue`. `server.firewall.set` (`{serverId, rules: [{port, proto: "tcp" | "udp",
from: "any" | IP | CIDR, action: "allow" | "deny"}]}`, admin, `servers:write`, high risk)
replaces the ufw rules RootAdmin manages and turns the firewall on; SSH always stays open.

`domain.protect.set` (`{hostname, allowIps, denyIps, blockPaths, maxBodyMb,
securityHeaders, rateLimit, banMinutes}`, admin, `servers:write`, high risk) filters
requests to a domain in Caddy: allow and deny lists (403), blocked paths (404), a body
size limit (413), security headers, and a per-address rate limit in requests a minute
that blocks the address (429) for `banMinutes`. `server.edge.bans` (`{serverId}`) lists
the addresses blocked now.

`secret.set` (`{name, value, projectId?, description?}`, admin, `secrets:write`, high
risk) stores a secret in the vault, or replaces its value with a new version. Leave
`projectId` out for a secret every project can use. `secret.remove` (`{name, projectId?,
force?}`) deletes one; it is refused while an environment variable refers to it unless
`force` is set. `secret.list` (`{projectId?}`, `projects:read`) returns names, versions,
dates and where each is used, never values. A project uses a secret by setting an
environment variable to `${secret:NAME}` (also inside a longer value); it is filled in at
deploy time.

`project.scan` (`{projectId, buildId?}`, member, `projects:read`, low risk) checks the app
packages (from lockfiles) and OS packages (from the image) of a build against the OSV
database: by default the build live in production. It returns counts by severity and the
top findings; the full list is on the Security page. `security.scanning.set`
(`{scanBuilds}`, admin) turns on checks after every build and a daily recheck of live
builds. Only package names, versions and ecosystems are sent to OSV.

`sso.oidc.set` (`{enabled, issuer, clientId, clientSecret?, clearSecret?, label?,
allowedDomains?, autoCreate?, defaultRole?, groupsClaim?, roleMap?, trustEmail?,
enforce?}`, admin, `team:admin`, high risk) sets up sign-in with an OpenID Connect
provider. It fetches the provider's discovery document first and refuses to save if it
is wrong. Register the redirect URI `APP_URL/login/sso/callback` at the provider. Only an
owner can turn on `enforce`, which stops passwords for everyone but owners.

`security.agent_mtls.set` (`{required}`, admin, `servers:write`, high risk) makes the panel
refuse server agents that are not on mutual TLS, except to register a client certificate.
It needs `AGENT_MTLS_PORT`. Agents use `POST /agent/v1/mtls` (`{clientCert}`, PEM) to have
their certificate pinned or renewed; enrollment can carry `clientCert` too.

## Fleet (M16)

`fleet.mesh.join` (`{serverId, endpoint?}`, admin, `servers:write`, high risk) joins a
server to the WireGuard mesh; `endpoint` is the public IPv4:UDP port peers reach it on
(default: the address its agent connects from, port 51888). `fleet.mesh.leave`
(`{serverId}`) takes it out; refused while it runs the registry or a project's copies.
`fleet.mesh.status` (`{}`, viewer, `servers:read`) returns each server's peers and last
handshakes. `fleet.registry.setup` (`{serverId}`, admin, high risk) runs the private
registry on a mesh server and gives every mesh server a client certificate; run it again to
move or renew it. `project.servers.set` (`{projectId, serverIds}`, member,
`projects:write`) sets the extra servers production copies also run on; it needs the
registry, all servers in the mesh, and no linked add-ons. Changes apply at the next deploy
or `project.scale`.

`project.sleep.set` (`{projectId, minutes}`, member, `projects:write`) makes a project's
deployments sleep after that many minutes without requests (5 to 10080; 0 turns it off and
wakes what sleeps). `project.sleep` and `project.wake` (`{projectId, deploymentId?}`) do it
now. Agents report a request on a sleeping hostname with `POST /agent/v1/wake` (`{host}`).

Several panels (ADR 0029): set `DB_CONNECTION=pg`, `DATABASE_URL`, the same `APP_KEY` and
`LIMITER_STORE=database` on every process. Only one process runs the scheduler at a time
(lease in `panel_leases`). Agents list the other panels in `fallback_urls`. The built-in
panel backup covers SQLite only; on Postgres, use `pg_dump`.

## Email (M21, beta)

Admins only, with scopes `mail:read` and `mail:write`.

`mail.server.install` (`{serverId, hostname, address?}`, high risk) puts a mail server on a
server or updates it; `mail.server.check` (`{serverId}`) looks at it, its DNS and outgoing
port 25; `mail.server.stop` (`{serverId}`, high risk) turns it off and keeps all mail.

`mail.domain.add` (`{serverId, domain}`) returns the DNS records to add. The domain starts
when `mail.domain.check` (`{domain}`) finds its MX record pointing here.
`mail.domain.set` (`{domain, active?, catchAll?}`) turns it on or off by hand and sets where
mail for unknown addresses goes (`null`: refused). `mail.domain.remove` (`{domain}`, high
risk) needs its mailboxes deleted first.

`mail.mailbox.create` (`{address, password, displayName?, quotaMb?}`), `mail.mailbox.set`
(`{address, enabled?, displayName?, quotaMb?}`) and `mail.mailbox.password` (`{address,
password}`, high risk). A password is turned into a hash when the request comes in and is
never stored. `mail.mailbox.delete` (`{address}`, high risk) keeps the mail for 14 days;
`mail.mailbox.restore` and `mail.mailbox.purge` take the `mailboxId` it returns.
`mail.mailbox.forward` (`{address, to?, keep?}`, high risk) passes new mail that is not spam
on to up to 10 addresses. Rules the person made in webmail are off meanwhile. `mail.alias.set` (`{alias, mailbox}`) and `mail.alias.remove` (`{alias}`). `mail.list`
(`{domain?}`) returns servers and domains, and with `domain` its records, mailboxes and
aliases.

`mail.server.set` (`{serverId, webmail?, mailboxHour?, domainHour?, pause?}`) turns webmail
on and sets the sending limits. A mailbox that reaches `mailboxHour` receivers in an hour, or
has at least 20 refused and a quarter of all, is paused: `mail.mailbox.set` with
`enabled: true` turns it on again. The alert rule event is `mail.paused`.
`mail.senders.set` (`{serverId, allow?, block?}`) replaces the lists of trusted and refused
senders. `mail.relay.set` (`{serverId, host?, port?, username?, password?}`, high risk) sends
all outgoing mail through an SMTP service; without `host` it goes direct again.

`mail.queue` (`{serverId}`) lists waiting mail and the latest refusals, without subjects or
text. `mail.queue.set` (`{serverId, action: "retry" | "delete", message?, sender?}`) takes one
message, or all of a sender.

`mail.project.connect` (`{projectId, environment, address}`, high risk) makes a mailbox for a
project and puts its login in `SMTP_*` variables (and `MAIL_*` for Laravel).
`mail.project.disconnect` (`{projectId}`) removes them and turns the mailbox off.

## DNS providers

Admins only, with scopes `dns:read` and `dns:write`.

`connection.set` (`{provider, token, keyId?, name?, auto?}`, high risk) connects `cloudflare`,
`route53`, `digitalocean`, `hetzner` or `porkbun`, after trying the login. `keyId` is for Route
53 and Porkbun. With `connectionId` it changes one. `connection.check` and `connection.remove`
take a `connectionId`.

`dns.records.check` (`{domain}`) compares what a site, mail domain or mail server name needs
with what the provider has. `dns.records.add` (`{domain}`) adds what is missing and lists in
`left` what exists with another value. `dns.records.replace` (`{domain, record}`, high risk)
changes one of those (`a`, `mx`, `spf`, `dkim`, `dmarc`, `imaps` or `submissions`) and returns
the old value in `before`. `domain` must be a name RootAdmin uses.

With `auto` on (the default), a new site, mail domain or mail server asks for
`dns.records.add` by itself. Projects of hosting customers never do.

## Hosting customers (M17)

Admins manage these (scopes `customers:read`, `customers:write`; only admins can grant them).
`package.set` (`{packageId?, name, description?, maxProjects?, maxCopies?, maxPreviews?,
maxAddons?, maxMemoryMb?, maxCpus?, copyMemoryMb?, copyCpus?}`; empty = no limit) and
`package.remove`. `customer.set` (`{customerId?, name, packageId, email?, externalRef?,
notes?}`) returns usage and any limits the customer is over. `customer.remove` is refused
while it has projects or add-ons. `customer.suspend` (`{customerId, reason}`, high risk) and
`customer.unsuspend`. `project.customer.set` (`{projectId, customerId | null}`) files a
project under a customer if it fits. `project.create` and `addon.create` take an optional
`customerId`. `customer.list` returns packages and customers with usage. The alert event
`customer.suspended` fires on suspension.

Customer people (M17 part 2) sign in at `/portal` with a session only: API tokens and MCP
refuse them. They can request only `project.build`, `project.deploy`, `project.scale`,
`project.undeploy`, `project.configure` (no domains), `project.env.set`/`unset`,
`project.sleep.set`, `project.sleep`, `project.wake`, `project.process.set`/`remove`,
`project.cron.set`/`remove`/`run`, `addon.restart` and `addon.link`/`unlink`, for their own
customer's projects and add-ons. Other ids answer "Not found". Staff invite them from the
customer page (`POST /customers/:id/invites`).

Resellers (M17 part 3). Admins: `reseller.set` (`{resellerId?, name, packageId?, email?,
externalRef?, notes?}`; the package, if set, caps all its customers together),
`reseller.remove`, `reseller.suspend` (`{resellerId, reason}`, also suspends its active
customers), `reseller.unsuspend`, `reseller.servers.set` (`{resellerId, serverIds}`),
`reseller.list`, and `panel.brand.set` (`{brandName?, brandColor?, logo?, supportEmail?, supportUrl?}`;
logo is a PNG, JPEG or WebP data URL up to 64 KB, `null` removes it). `package.set` and
`customer.set` take an optional `resellerId`. Reseller people sign in at `/reseller` with a
session only and can request, for their own records: `package.set`/`remove`,
`customer.set`/`remove`/`suspend`/`unsuspend`, `reseller.brand.set`, `domain.claim`
(`{hostname}`), `domain.claim.verify`/`remove` (`{claimId}`), `project.create` (with
`customerId`, on a server assigned to them), `project.delete`, `project.configure` with
`productionDomain`/`previewDomain` (covered by a verified claim), and the customer project
operations above. A claim is verified by a TXT record `_rootadmin-challenge.<host>` with value
`rootadmin-verify=<token>`. Logos are served at `/brand/logo` and `/brand/logo/:resellerId`.

Billing systems (M17 part 4, WHMCS module in `plugins/whmcs`). Accounts are named by the
billing reference `ref` (e.g. `whmcs:42`): `billing.account.set` (`{ref, kind?:
customer|reseller, package, name, email, password?}`; creates or updates the account on a
provider package by name, with one person who signs in by email), `billing.account.get`,
`billing.account.suspend` (`{ref, reason}`), `billing.account.unsuspend`,
`billing.account.terminate` (keeps all data; people turned off; status `terminated`) and
`billing.account.password` (`{ref, password}`, 12+ characters). `POST
/api/v1/billing/login-links` (`{ref}`, admin token with `customers:write`) returns `{url,
expiresAt}`: a sign-in link for the account's person that works once within 60 seconds.

## Template catalogue (M18)

`catalogue.list` (viewer) lists templates: id, source (`repoUrl`, `branch`, `rootDir`), the
add-ons each creates and the variables it sets. `template.deploy` (`{templateId, name,
serverId, customerId?}`, member with `projects:write`; tokens also need `databases:write` when
the template has add-ons) creates the project, add-ons, links and variables, then requests
`project.build` (its id is `buildOperationId` in the result). A variable value may contain
`${link:NAME}`, filled at each deploy from a linked add-on's variable (e.g. `DB_URL` =
`${link:DATABASE_URL}`).

Apps (part 2: `wordpress`, `ghost`, `n8n`, `uptime-kuma`, `gitea`) have no code to build:
`template.deploy` deploys their allow-listed image straight away (`deployOperationId` in the
result) with a data volume. They run one copy in production only, so builds, previews,
scaling, extra servers, workers and cron jobs are refused for them. `template.deploy` also
takes an optional `productionDomain`. Variables may use `${link:NAME:part}` (part is `host`,
`port`, `hostport`, `user`, `password` or `database` of the add-on's URL) and
`${project:url}`.

## Imports from Vercel and Netlify (M18)

`import.preview` (`{provider: "vercel"|"netlify", token, teamId?}`, member with
`projects:write`) lists the account's projects: `repoUrl`, `branch`, `rootDir`, `framework`,
`domains`, `variables` (names only), `hidden` (values the provider will not reveal),
`skipped` and `notes`. `import.run` (`{provider, token, teamId?, sourceIds, serverId,
gitToken?, customerId?, domains?, build?}`) creates one project per id with its variables and,
unless `build` is false, requests its first build. `domains: true` attaches the first custom
domain; do that only once its DNS points at the server. The token is used for that request
only and stored nowhere else.


## Sites from a cPanel backup (M18)

`POST /imports/cpanel` (session, member) takes the full backup as the raw body
(`Content-Type: application/octet-stream` or `application/gzip`, optional `X-File-Name`) and
answers `{importId, fileName, size, summary}`; `summary.sites` lists `domain`, `docRoot`,
`aliases`, `wordpress` and `dbName`, and `summary.databases` lists `dump`, `name` and `size`.
Uploads expire after a day; the cap is `CPANEL_IMPORT_MAX_MB` (default 8192).
`cpanel.import` (`{importId, serverId, customerId?, domains?, sites: [{docRoot, name, domain?,
database?}]}`, member with `projects:write`, plus `databases:write` when a site has a
database) creates a PHP 8.4 project per site, a MariaDB add-on for its dump, copies the files
and deploys. The archive is deleted when the import ends.

`cpanel.fetch` (`{host, port?, user, token}`, member with `projects:write`) gets the backup from
the cPanel account itself: cPanel makes a full backup, RootAdmin downloads it over FTPS through
a temporary FTP account that sees only that file, and removes the account and the backup from
cPanel afterwards. Its result has the same shape as an upload (`importId`, `fileName`, `size`,
`summary`) for `cpanel.import`. In the browser: `POST /imports/cpanel/fetch` answers
`{operationId}`; `GET /imports/cpanel/fetch/:id` answers `{status: "running"|"done"|"failed",
upload?, error?}` to the person who started it.

`cpanel.fetch_url` (`{url}`, member with `projects:write`) downloads a cPanel full backup from an
https link (no user name or password in it; public addresses only; at most 3 redirects, each
checked again; capped at `CPANEL_IMPORT_MAX_MB`). The link is a sensitive field (stored
encrypted), since signed links carry their own credentials. Its result has the upload's shape.
In the browser: `POST /imports/cpanel/url` (`{url}`) answers `{operationId}`; follow it with
`GET /imports/cpanel/fetch/:id`.

## Plugins (M18)

Admins manage plugins with `plugin.install` (`{url, setupCode, privateOk?}`), `plugin.refresh`,
`plugin.approve`, `plugin.set` (`{pluginId, enabled}`) and `plugin.remove`, all with
`team:admin`. A plugin's operations appear as `plugin.<id>.<name>` (scope `tools:call`) in the
catalog, the CLI and MCP. The protocol a plugin implements is in
[packages/plugin-sdk/README.md](../packages/plugin-sdk/README.md) and ADR 0039.

## Terraform provider (M18)

`terraform-provider/` is a Terraform and OpenTofu provider built on the read views above and
on operations: `rootadmin_project`, `rootadmin_env_var`, `rootadmin_addon`,
`rootadmin_addon_link`, `rootadmin_domain` and the `rootadmin_server` data source. See
[terraform-provider/README.md](../terraform-provider/README.md) and ADR 0040.

## Updates

Admin operations with the `servers:write` scope (`panel.update.check` needs `servers:read`):

| Operation | Input | What it does |
| --- | --- | --- |
| `panel.update.check` | | Looks for new releases now |
| `panel.update` | `version` (optional) | Updates the panel and its own server's agent. High risk: AI agents need approval |
| `panel.channel.set` | `channel`: `stable` or `beta` | Which releases this installation follows |
| `panel.update.set` | `autoCheck`, `updateAgents` | Automatic checks, and agents following the panel |
| `server.agent.update` | `serverId` | Moves one server's agent to the panel's version |

`panel.update` restarts the panel, so requests fail for about a minute. Read the operation
again afterwards: it ends as `succeeded`, or `failed` with the reason when it was rolled back.
The alert event `panel.update` tells when a new version is available.
