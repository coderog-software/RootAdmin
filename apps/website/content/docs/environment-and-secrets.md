---
title: Environment variables and secrets
description: Configure apps with encrypted environment variables, a write-only secrets vault, and values filled in from linked databases.
group: Guides
order: 11
---

## Environment variables

Each project has environment variables for **production** and for **previews**. Add them on the project page under **Environment variables**. Values are encrypted at rest with your `APP_KEY`, are never shown again in the UI or the API (only their names and versions), and take effect at the **next deploy**.

## The secrets vault

For values you share between projects or rotate often (API keys, passwords), use **Secrets**:

1. Open **Secrets**, add a secret such as `STRIPE_KEY`, and choose **Shared with every project** or one project. A project secret wins over a shared one with the same name.
2. In a project, set a variable to `${secret:STRIPE_KEY}`. It can also be part of a longer value, for example `postgres://app:${secret:DB_PASSWORD}@db/app`.
3. Deploy. The real value is filled in at deploy time.

Secrets are **write-only**: nobody, including the copilot and AI agents, can read a value back. Replacing a value creates a new version. Values are masked in runtime logs and in anything sent to the copilot. A secret that a variable still uses cannot be removed unless you force it.

The vault key comes from `APP_KEY` (or `VAULT_KEY`, if you set one). Keep a copy with your backups: a restored panel cannot open secrets without it.

## Values from linked add-ons

Linking a database or bucket to a project adds its connection variables at the next deploy:

| Add-on | Variables |
| --- | --- |
| Postgres, MySQL, MariaDB | `DATABASE_URL` |
| Redis, Valkey | `REDIS_URL` |
| S3 storage | `S3_ENDPOINT`, `S3_REGION`, `S3_BUCKET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` |

Linking two of a kind? Give the link a prefix: `CACHE` gives `CACHE_REDIS_URL`.

Your app may expect other names. Variables can refer to linked values, and are filled in at every deploy:

- `${link:DATABASE_URL}` is the whole value, for example `DB_URL=${link:DATABASE_URL}`.
- `${link:DATABASE_URL:host}` is one part: `host`, `port`, `hostport`, `user`, `password` or `database`.
- `${project:url}` is the project's own production URL.
