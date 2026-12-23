# 0048. Docker Compose projects

Date: 2026-12-20
Status: Accepted

## Context

The owner asked that RootAdmin "supports custom Docker Compose apps", with Docker staying
optional (ADR 0042). A compose file is code from a repository: run as written, it could
mount the host's root folder or the Docker socket, run privileged, join the host network
or publish ports past Caddy. Any of those hands a customer the server.

## Decision

- A project's runtime may be **compose** (Docker only). The project names the compose
  file (default: `compose.yaml`, `compose.yml`, `docker-compose.yaml`,
  `docker-compose.yml`) and the web service (default: the only one, or `web`).
- The agent refuses the raw file if it uses keys that read other files (`env_file`,
  `include`, `extends`, `secrets`, `configs`, `label_file`) or links out of the
  repository. Docker Compose itself then normalizes it (`config --format json`, empty
  environment, `--env-file /dev/null`), and the agent checks the result against an
  allow-list of top-level, service, build, volume and network keys. Only named volumes
  and tmpfs are allowed; build contexts and Dockerfiles must be inside the repository
  after following links. Anything not on the list is refused by name, so new Compose
  features are closed until reviewed.
- Built services get RootAdmin image names per build; pulled images are pinned by
  digest, so a redeploy or rollback runs the same images. The checkout is deleted after
  the build; the normalized stack is kept as the build's record.
- At deploy the agent rewrites the stack: `no-new-privileges`, `pids_limit` 512, the
  customer's slice as `cgroup_parent`, the project's memory and CPU limits on each
  service, the project's environment on each service (in a root-only file), restart
  `unless-stopped` unless set. All published ports are dropped; the web service alone is
  published on the deploy's loopback port and joins the add-on network.
- Named volumes become `ra-vol-<project>-<volume>` and survive deploys. Like catalogue
  apps (ADR 0035), a stack therefore runs **one copy, in production only**: no copies,
  previews, extra servers, workers or cron jobs (those are services in the file), and a
  deploy stops the old stack first and starts it again if the new one fails.
- The Docker install from the panel also installs the Compose plugin from the
  distribution.

## Consequences

- Customers can run multi-service apps (an app with its own database, cache and queue)
  from their repository with no new dependency in RootAdmin.
- Some compose files need small changes: host folders become named volumes, `env_file`
  values become project variables, and ports other than the web service are not reachable
  from outside.
- Each built service is a plain `docker build` with the customer's slice as its cgroup
  parent, so build steps count against the customer's package (added after the first
  version, which used `docker compose build`).
- Deleting a project stops every copy and worker and removes its domains. Its volumes
  (compose stacks and catalogue apps) are kept unless the request sets `deleteData`; the
  agent's `project.volumes.remove` deletes only `ra-vol-<project>-` volumes it labelled
  for that project, plus a catalogue app's `ra-vol-<project>-data`.
- Not covered yet: OS package scanning of compose images, and per-service health checks
  beyond Compose's own.
