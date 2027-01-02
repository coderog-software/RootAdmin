# ADR 0011: Runtimes: workers, cron, health checks and limits on plain Docker

- Status: proposed (2026-12-12)

## Context
Module M9 needs background workers, scheduled jobs, real health checks, resource limits
and PHP/Laravel support, still on one server, without Kubernetes, Redis or a job queue.

## Decision
- **Health checks**: a project may set a health path. The agent then requires
  `GET http://127.0.0.1:<port><path>` to answer 2xx/3xx (no redirects followed, no proxy)
  before traffic moves; otherwise a TCP check, as before.
- **Limits**: memory (MB) and CPU cores per project become `--memory` and `--cpus` on every
  container of the project; `--pids-limit 512` is always set.
- **Workers**: named commands (argv, no shell) run as extra containers from the same image,
  production only, started after the web container is healthy and before the route moves.
  A worker that exits within 5 seconds fails the whole deploy; the live version stays.
  Old workers are removed with the old web container.
- **Cron**: five-field schedules in UTC, parsed by a ~100-line parser in the panel. A
  scheduler in the web process claims each due minute with a conditional UPDATE (so a job
  never runs twice for a minute, even with several panel processes) and requests the
  `project.cron.run` operation. The agent runs the command with `docker run --rm` from the
  live production image, with the production env vars and a timeout.
- **PHP and Laravel**: detected from `composer.json`, `artisan` and `index.php`, built with
  Composer (and Vite assets when present) and served by FrankenPHP (PHP inside Caddy) on
  port 8080: one small container, no separate nginx or PHP-FPM.

## Consequences
- No new dependencies in the panel or the agent.
- Cron runs and their output are operations, so they show in Operations and the audit trail.
- Replicas, HTTP health checks for workers and per-process limits are later work.
