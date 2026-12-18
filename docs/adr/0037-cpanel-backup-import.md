# ADR 0037: Sites from a cPanel full backup (M18)

- Status: proposed (2026-12-18)

## Context
cPanel sites have no Git repository: they are a folder of PHP files (often WordPress) and
MySQL databases. The owner asked for two ways in: (A) upload a cPanel full backup, and
(B) connect with a cPanel API token. This ADR covers A; B will ask cPanel to make the same
backup and then reuse this pipeline.

## Decision
- **Upload, read, then choose.** `POST /imports/cpanel` streams the `.tar.gz` straight to
  `tmp/imports/<id>.tar.gz` (mode 0600), hashing it on the way, with a size cap
  (`CPANEL_IMPORT_MAX_MB`, default 8192). A dependency-free tar.gz reader then finds the
  sites (`userdata/main` and each domain's `documentroot`, falling back to `sds2`),
  WordPress (`wp-config.php` `DB_NAME`) and the dumps in `mysql/`. Only small files
  (256 KB or less) are ever read into memory. Uploads expire after a day.
- **`cpanel.import`** (member, `projects:write`; plus `databases:write` for tokens when a
  site has a database) checks every chosen site and dump against that summary, then per
  site: creates a project on the new runtime app `php-apache`, a MariaDB add-on linked to
  it with `DB_*` (and `WORDPRESS_DB_*`) variables from `${link:...}`, runs the agent job
  `cpanel.site`, and deploys. A site that fails does not stop the others.
- **Only the chosen server's agent can download the archive**, only while that import is
  running and unexpired (`GET /agent/v1/imports/:id/archive`). The agent checks size and
  sha256 before using it. After the import the archive is deleted.
- **What the agent copies.** Only `homedir/<docroot>/`: regular files and folders, owned by
  www-data, set-id bits stripped; links and devices are left out. It writes into a new
  volume only (refuses one that exists) through a throwaway container with no network.
  `wp-config.php` is rewritten to read its database settings from the environment. The dump
  is streamed into the add-on with `DEFINER` clauses removed and `CREATE DATABASE`/`USE`
  lines commented out, so it lands in the add-on's own database. `mysql.sql` (grants),
  `.ssh`, mail and everything else in the home folder are never read.
- **Runtime.** `rootadmin/php-apache:8.4` is built by the agent from a pinned Dockerfile on
  `php:8.4-apache` (gd, mysqli, pdo_mysql, zip, intl, opcache, exif, bcmath; mod_rewrite,
  headers, expires, remoteip) and rebuilt with `--pull` when older than 7 days, so
  `.htaccess` rules keep working and base-image fixes arrive.
- **Domains are opt-in**, as with other imports.

## Consequences
- Email accounts, cron jobs, DNS zones, FTP users and PHP versions other than 8.4 are not
  carried over. Sites that hard-code `localhost` for MySQL outside `wp-config.php` need
  their settings changed to the `DB_*` variables.
- Very large uploads may hit the HTTP server's request timeout; option B (the agent fetches
  the backup itself) avoids that.
- The agent runs `cpanel.site` only with `"builds": {"enabled": true}`, like other jobs that
  build images.
- No new dependencies.
