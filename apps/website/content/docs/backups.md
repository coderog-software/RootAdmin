---
title: Backups and restores
description: Encrypted, scheduled backups of databases, storage buckets and the panel itself, to S3 or local disk.
group: Guides
order: 21
---

RootAdmin backs up add-on databases, storage buckets and its own database. Every backup is encrypted with AES-GCM **on the server, before it is stored**, in an open format (RAB1) you can decrypt without the panel.

## 1. Add a target

Open **Backups** and add a target:

- **S3-compatible storage**: endpoint, bucket, region, optional folder, access key and secret (stored encrypted). Works with AWS S3, Cloudflare R2, Backblaze B2, Garage, MinIO and others.
- **Server disk**: the add-on's own server (or the panel host, for panel backups).

Use **Test** to check it. Each target has its own encryption key; **Show key** reveals it to admins. Keep a copy somewhere safe.

## 2. Back up now, or on a schedule

- **Back up now** runs one backup of a database or bucket.
- A **schedule** uses a cron expression in UTC (for example `0 */6 * * *`) and keeps the newest N backups.

Supported kinds: Postgres, MySQL, MariaDB, Redis, Valkey, and S3 buckets (every object). A failed backup raises the `backup.failed` alert.

## 3. Restore

Pick a backup and **Restore**. Restoring replaces the data, so it is a high-risk operation that only admins can run, with a confirmation step.

## Back up the panel

The panel can back up its own SQLite database to a target on a schedule (admins only). On Postgres (several panels), use `pg_dump` instead.

To restore the panel: stop it, decrypt the backup to the panel's database file (keep the old one aside), and start it again with the **same** `APP_KEY`.

## Decrypt a backup without the panel

```sh
rootadmin-agent decrypt-backup --key-file key.txt < backup.rab | gunzip > dump
```

Or, on the panel host:

```sh
node ace backup:decrypt --in backup.rab --out dump --key-file key.txt
```

## What is not backed up yet

Data volumes of catalogue apps and Compose stacks are not included in scheduled backups yet. Back them up with your own tooling for now.
