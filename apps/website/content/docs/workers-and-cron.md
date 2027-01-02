---
title: Workers and cron jobs
description: Run queue workers next to your app and scheduled commands from the live build.
group: Guides
order: 15
---

## Workers

A worker is a long-running process started from the same build as the web app, for example a queue worker. Add one on the project page under **Workers**:

| Field | Example |
| --- | --- |
| Name | `queue` |
| Command | `php artisan queue:work` or `node worker.js` |

Workers run in production only and deploy and roll back with it. Natively they are systemd services that restart if they stop; with Docker they are containers.

## Cron jobs

A cron job runs a command on a schedule (in UTC) from the **live production build**: as a sandboxed one-off process for native projects, or in a fresh container with Docker.

| Field | Example |
| --- | --- |
| Name | `nightly-report` |
| Schedule | `*/5 * * * *` or `@daily` |
| Command | `php artisan schedule:run` |
| Timeout | Optional, in seconds |

Run a job by hand from the project page to test it. Failed runs can raise the `cron.failed` alert (see [Monitoring and alerts](/docs/monitoring-and-alerts/)).

## Limits per project

The project's **Memory** and **CPU cores** settings apply to the web app, workers and cron jobs alike. For hosting customers, everything they run also shares their package's limits.
