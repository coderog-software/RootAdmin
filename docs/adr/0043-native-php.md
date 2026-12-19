# 0043. Native PHP: a PHP-FPM pool per project

Date: 2026-12-19
Status: Accepted

## Context

ADR 0042 made static sites and Node apps run without Docker. PHP (plain PHP, Laravel,
anything with `composer.json`) still needed Docker, yet it is the most common thing a
hosting panel runs. cPanel-style panels share one PHP-FPM service between all sites; that
puts every site's code in one process tree and one set of PHP settings.

## Decision

- **Detection.** A project with `composer.json`, `index.php` or `public/index.php` (and no
  Dockerfile-only setup) builds natively as `php`, or `laravel` when `artisan` is present.
  The web root is `public/` when `public/index.php` exists, otherwise the project root.
- **PHP from the distribution.** The first PHP build installs `php-fpm`, `php-cli`, common
  extensions (mbstring, xml, curl, zip, intl, bcmath, gd, sqlite3, mysql, pgsql), `composer`
  and `unzip` with `apt-get`, so packages are signed by the server's own package
  repository and updated with it. The distribution's shared `php<ver>-fpm` service is
  turned off.
- **Builds** run `composer install --no-dev --optimize-autoloader` and, when
  `package.json` has a `build` script, `npm ci` and `npm run build`, all as the project's
  user in the same sandbox as Node builds (ADR 0042).
- **One pool per copy.** Each running copy is its own PHP-FPM master (systemd service
  `ra-<project>-<env>-<n>`, the project's own user, the same sandboxing and limits as Node
  apps) with one `ondemand` pool on a loopback port. `pm.max_children` follows the memory
  limit (one per 64 MB, 2 to 32). Environment variables come from systemd
  (`clear_env = no`), so secrets are never written to the pool file in
  `/etc/rootadmin/php`. Logs go to the journal.
- **Caddy talks FastCGI directly.** The route serves files from a root-owned copy of the
  web root and sends `*.php` and front-controller requests (`try_files {path}
  {path}/index.php index.php`) to the pool over FastCGI. PHP files and dot files are never
  served as files.
- **Laravel.** `storage/` is a link to `<sites>/<project>/data/storage`, seeded from the
  first release, so uploads, sessions and logs survive deploys; `bootstrap/cache` is
  writable. The release is otherwise read-only to the running app.
- Health checks test the pool's port (PHP-FPM does not speak HTTP); blue/green, rollback,
  limits and previews work as for other copies.

## Consequences

- A default server runs PHP and Laravel sites with no Docker and no shared PHP process.
- The PHP version is the distribution's (8.3 on Ubuntu 24.04). Choosing a PHP version per
  project needs another package source and is left for later.
- Files served by Caddy are the build's copy of the web root: files a running app writes
  (for example `php artisan storage:link` uploads) are not served from disk yet.
- Still not native: Python, workers, cron jobs (added in ADR 0044), copies on other servers.
