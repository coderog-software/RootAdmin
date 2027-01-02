# ADR 0038: Fetch a cPanel backup with an API token (M18)

- Status: proposed (2026-12-18)

## Context
Option B of the cPanel import (ADR 0037): the person gives a cPanel API token instead of
uploading a file. cPanel's API can make a full backup (`Backup::fullbackup_to_homedir`)
but documents no way to download a file with a token: tokens cover `/execute` (UAPI) and
`/json-api` calls, not the browser's download URL. Other routes were weighed:
`fullbackup_to_ftp` sends plain FTP over the internet; `fullbackup_to_scp_*` needs an SSH
server on our side (a new dependency or an OS user); `Fileman::get_file_content` is for
text files.

## Decision
- **`cpanel.fetch`** (member, `projects:write`, token is a sensitive field):
  1. `DomainInfo::list_domains` (main domain) and API 2 `Backups::listfullbackups` (what
     exists already).
  2. `Backup::fullbackup_to_homedir`, then poll `listfullbackups` every 15 s (up to 3 h)
     until a new file is `complete`.
  3. `Ftp::add_ftp` makes a throwaway account (`raimport<random>`, random 24-byte
     password, folder `rootadmin-import-<random>`), and API 2 `Fileman::fileop move` puts
     the backup in that folder, so the account can see that file and nothing else.
  4. A dependency-free **explicit FTPS** client downloads it: `AUTH TLS` before the login,
     `PROT P` so data is encrypted too (resuming the control TLS session, which ProFTPD
     requires), certificates checked against the host name, plain FTP never used. The data
     connection goes to the control connection's address whatever the server names, and
     the host must resolve to a public address (as with `safe_http`).
  5. **Always** afterwards: `Ftp::delete_ftp` with `destroy=1` removes the account and its
     folder (with the backup); if the move never happened the backup is unlinked instead.
- The result is a row like an upload (24 h, mode 0600 in `tmp/imports`), so the person
  then chooses sites and runs `cpanel.import` exactly as in option A.
- The page starts a fetch with `POST /imports/cpanel/fetch` and polls
  `GET /imports/cpanel/fetch/:id`, which answers only the person who started it.
- `cpanel.import` now refuses an upload made by someone else unless the requester is an
  admin.

- **From a link** (added with this ADR): `cpanel.fetch_url` downloads a backup from an https
  link with `safeDownload` (the `safe_http` address guard, applied again on each of at most
  3 redirects, size cap, no cookies or auth). The link is a sensitive field.

## Consequences
- The cPanel account must have the FTP feature and FTPS (TLS) enabled; most do. The host
  name must match the server's certificate, so use the server name you sign in to cPanel
  with (often `serverN.host.com`), not the site's domain.
- The backup holds the whole account, so it is never left on cPanel by RootAdmin; the
  person should still delete the token after the import.
- No new dependencies.
