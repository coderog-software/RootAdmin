# 0044. Native workers and cron jobs

Date: 2026-12-19
Status: Accepted

## Context

Native projects (ADRs 0042, 0043) still refused workers and cron jobs, so a Laravel app
with a queue or a scheduler, or a Node app with a background job, needed Docker.

## Decision

- **Same panel requests.** Workers stay `container.run` with `worker: true` and a command;
  cron jobs stay `container.once`. When the image names a native build, the agent runs
  them natively. The panel is unchanged apart from wording.
- **Workers** are systemd services like app copies: the project's user, the build's
  release as working folder, the same sandbox and limits, no port. They restart always
  (queue workers exit on purpose after a number of jobs). Healthy means still running
  after a grace period (5 s).
- **Cron jobs** run in a transient unit (`systemd-run --wait --pipe`) with the same
  sandbox, the project's memory and CPU limits and `RuntimeMaxSec` set to the job's
  timeout. The agent returns the exit code and output tail, as for containers.
- **Commands.** `node`, `npm` and `npx` are the agent's Node.js; a path with a slash is
  inside the release (`./bin/task`; `..` is refused); other names are looked up in
  `/usr/bin` and `/bin` (`php` after PHP is installed). Arguments are quoted for systemd
  (`%` and `$` doubled), so nothing is expanded. Static sites have no process and refuse
  workers and cron jobs.
- **Secrets** reach cron jobs through a root-only environment file that systemd reads
  (`-p EnvironmentFile=`), never on a command line, and the file is deleted afterwards.

## Consequences

- Laravel's `php artisan queue:work` and `schedule:work`, and Node workers, run without
  Docker.
- Still not native: Python (added in ADR 0045), copies on other servers, per-process resource stats.
