# ADR 0035: Catalogue apps (M18 part 2)

- Status: proposed (2026-12-18)

## Context
Part 1 of the catalogue deploys code from git. Many people want off-the-shelf apps
(WordPress, Ghost, n8n, Uptime Kuma, Gitea) that ship as official images and keep data on
disk. The agent today only runs images it built itself (`rootadmin/...`), and containers
have no volumes.

## Decision
- **An agent allow-list of apps** (`agent/internal/container/apps.go`), like add-ons' known
  images. The panel names an app, never an image: `container.run` with `app` set ignores
  any other image and refuses commands and workers. Tags follow a major line
  (`wordpress:6-php8.4-apache`, `ghost:6-alpine`, `n8nio/n8n:2`, `louislam/uptime-kuma:2`,
  `gitea/gitea:1`) and are pulled on every deploy, so a redeploy picks up security fixes.
  Vaultwarden was left out: its image has no major-line tag to follow.
- **Named docker volumes only** (`ra-vol-<slug>-data`), mounted at a path the allow-list
  names for that app. Never a host path; volumes are refused for non-app containers.
- **Projects get an `app` column.** `template.deploy` for an app creates the project with
  no repository, its add-ons, links and variables, then a stand-in build (`framework:
  app`, `trigger: catalogue`) and requests `project.deploy` as the same person. Deploys,
  rollbacks, logs, domains, sleep and wake work as for any project.
- **One copy, production only.** A volume is not safe to share, so app projects refuse
  builds, previews, `project.scale` above 1, extra servers, workers and cron jobs. A
  redeploy stops the old copy before starting the new one (a short outage instead of
  blue/green); if the new copy fails, the old one is started again, or left asleep so the
  next visit wakes it.
- **Variables reach inside connection URLs**: `${link:NAME:host|port|hostport|user|password|database}`
  and `${project:url}` (https://domain, or the loopback address without one), so apps that
  want separate settings (`WORDPRESS_DB_HOST`, Ghost's `database__connection__*`, Gitea's
  `GITEA__database__*`) follow the add-on. Generated secrets (n8n's encryption key, Gitea's
  secret key) are fresh per project. n8n and Ghost are told to listen on 0.0.0.0 (they fail
  on hosts without IPv6 otherwise); n8n's telemetry and version checks are off.
- `template.deploy` takes an optional `productionDomain` for every template.

## Consequences
- **The first visitor creates the admin account** in each of these apps. The catalogue
  page says so; set a domain and finish setup right after the deploy.
- Deleting a project keeps its volume (like images); remove it on the server if wanted.
  Volume backups are not part of M12 yet; the add-on database is backed up as before.
- New apps need an agent release and a panel entry; a test checks the two lists match.
