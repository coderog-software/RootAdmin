# ADR 0010: Deployments are containers behind Caddy, switched blue/green

- Status: proposed (2026-12-12)

## Context
Module M8 turns a build (M7) into a running app with a production URL, previews per
branch and instant rollback, on a single server without Kubernetes.

## Decision
- A deployment runs one build's image with `docker run` on the project's server,
  published only on `127.0.0.1:<port>` (ports 20000-29999, allocated by the panel).
  Caddy (M6) is the only way in from outside.
- Blue/green: the new container must accept TCP connections (and keep running) before the
  hostname's route moves to it. Then the previous container of that environment is
  removed. A failed health check removes the new container and leaves traffic alone.
- Environments: `production` (the project's branch, `production_domain`) and `preview`
  (any other branch, `<branch>.<preview_domain>`, wildcard DNS). A push to another branch
  builds and deploys a preview when a preview domain is set; deleting the branch stops it.
- Rollback and promote are the same action: deploy an older (or preview) build to
  production. Images stay on the server, so this takes seconds.
- Environment variables are per environment, encrypted with `APP_KEY`, passed to Docker
  through a mode-0600 env file that is deleted right after start (never argv), and only
  their names reach the browser. `PORT` is set to the container port.
- Containers run with `--restart unless-stopped` and `no-new-privileges`, labelled
  `rootadmin.managed=true`; the agent only removes containers named `ra-*`.

## Consequences
- No new dependencies. Deploy and build share the agent's `builds.enabled` switch.
- TCP health checks only for now; HTTP health paths, resource limits and multiple replicas
  come with M9 (runtimes).
- Comments on pull requests with the preview URL need the GitHub/GitLab app work.
