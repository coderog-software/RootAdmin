---
title: Databases and storage
description: Create Postgres, MySQL, MariaDB, Redis, Valkey or S3 storage next to your apps and link them in one click.
group: Guides
order: 12
---

Add-ons are databases and storage that RootAdmin runs for you. They run in Docker on a private network called `rootadmin`, with **no ports published on the host**, so only apps on the same server can reach them.

> Add-ons need Docker on the server. Turn it on from the server's page with **Install Docker**, or install with `--with-docker`.

## Kinds and versions

| Kind | Versions |
| --- | --- |
| PostgreSQL | 18, 17, 16 |
| MySQL | 8.4 |
| MariaDB | 11.8 |
| Redis | 8 |
| Valkey | 8 |
| S3 storage | Garage 2.2 |

## Create and link

1. Open **Databases** and create an add-on: a name (for example `shop-db`), a type, a server and optionally a memory limit.
2. Open it and **link** it to a project on the same server.
3. Deploy the project. It now has `DATABASE_URL`, `REDIS_URL` or the `S3_*` variables (see [environment variables](/docs/environment-and-secrets/#values-from-linked-add-ons)).

Passwords are generated for you, stored encrypted, and never returned by the API. Deleting an add-on needs an admin and keeps its data volume unless you ask for the data to be deleted too.

## Back it up

Every add-on kind can be backed up on a schedule, encrypted, to S3 or the server's disk. See [Backups](/docs/backups/).

## Limits

- An add-on lives on one server. Projects linked to an add-on run on that server (they cannot spread over a [fleet](/docs/multi-server/) yet).
- Hosting customers' add-ons count against their package.
