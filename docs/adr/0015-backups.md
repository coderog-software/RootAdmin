# ADR 0015: Encrypted database backups without a backup tool

- Status: proposed (2026-12-12)

## Context
Module M12 needs backups and restores for the add-on databases (M10), to storage that
survives the loss of the server. Tools like restic, borg or pgBackRest are capable but
each is another binary, format and set of credentials to manage, and most do not cover
MySQL, Redis and PostgreSQL alike. RootAdmin should stay light.

## Decision
- **Logical dumps inside the add-on container.** The agent runs a fixed command per kind
  through `docker exec … sh -c`: `pg_dump --format=custom`, `mysqldump` / `mariadb-dump
  --single-transaction`, and `redis-cli` / `valkey-cli --rdb` (through a temporary file;
  `--rdb -` appends the replication EOF marker). Credentials come from the container's own
  environment, so no secret appears in docker's arguments. Databases keep serving.
- **Stream, compress, encrypt, upload.** The dump is gzip-compressed and encrypted on the
  server, then streamed to the target. Nothing unencrypted touches the disk.
- **Encryption format** (`agent/internal/backup/crypt.go`): `RAB1`, a 16-byte salt, then
  64 KiB chunks sealed with AES-256-GCM. The key is HKDF-SHA256 of the target's 32-byte
  key and the salt. The nonce is the chunk number and each chunk's header (length and a
  last-chunk flag) is authenticated, so reordered, dropped, truncated or extended files
  fail to decrypt. Standard library only.
- **Targets**: any S3-compatible service through a ~300-line SigV4 client (path-style;
  multipart uploads in 16 MiB parts, aborted on failure), or the server's own disk (files
  mode 0600 under the agent data directory, written atomically). Plain http is only
  allowed to private IPs, for a Garage add-on.
- **Keys live in the panel**, one per target, encrypted with `APP_KEY`. Admins can reveal a
  key (audited) to keep it elsewhere; `rootadmin-agent decrypt-backup --key-file` decrypts
  a backup without the panel.
- **Restore is checked before it starts.** The agent downloads and decrypts the whole
  backup into a temporary 0600 file and verifies the gzip stream first, so a damaged or
  cut-off backup never reaches the database. PostgreSQL restores run in a single
  transaction. Redis and Valkey are stopped, the snapshot is loaded by a throwaway server
  in a helper container, which rewrites the append-only files, and the add-on starts again.
- **Panel**: backups, targets and schedules are operations (`backup.*`, scope
  `backups:write`). Restore and delete need an admin; restore is high risk, so AI agents
  (capped below admin) cannot restore. Schedules use the M9 cron scheduler with the same
  conditional-UPDATE claim, and keep the newest N scheduled backups. Failures raise the
  `backup.failed` alert.

## Consequences
- No new dependencies, binaries or services.
- Logical dumps are not point-in-time recovery. WAL/binlog archiving is a later option.
- App containers have no persistent volumes yet (M9 apps are stateless), so there is
  nothing to back up there until volumes exist.

## Part 2: storage add-ons and the panel itself
- **Storage add-ons (Garage)**: the agent reads the bucket with the add-on's own keys over
  the private network (it finds the container's address itself; the panel cannot set the
  endpoint) and writes a tar stream, one entry per object with its content type in a PAX
  record. The tar goes through the same gzip and RAB1 encryption. Restore writes every
  object back first, then deletes objects that are not in the backup, so the bucket ends
  up exactly as backed up. A bucket cannot be backed up into itself.
- **The panel's database**: the panel takes a consistent SQLite copy (`VACUUM INTO`) while
  it runs, gzips and encrypts it in RAB1 (`app/services/rab.ts`, the same format as the
  agent, so either can read the other's files) and puts it on the target: an S3 target
  through a small SigV4 client (one signed PUT, up to 5 GB), or a local target under
  `tmp/backups` on the panel host. Operations `backup.panel.run`,
  `backup.panel.schedule.set` and `backup.panel.schedule.remove` need an admin.
- **Panel restore is offline on purpose.** Swapping the database under a running panel is
  unsafe, and in a disaster the panel is gone anyway. Stop the panel, run
  `node ace backup:decrypt --in backup.rab --out tmp/db.sqlite3 --key-file key.txt`, and
  start it with the same `APP_KEY`. Without the target key and `APP_KEY` a panel backup
  cannot be used, so both must be kept outside the server; the UI says so.
