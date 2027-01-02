---
title: Docker Compose apps
description: Run your repository's own compose file, checked for unsafe settings before anything starts.
group: Guides
order: 14
---

With Docker on, a project can run the compose file from its repository: `compose.yaml` or `docker-compose.yml` in its root directory, or a path you set.

## Set it up

1. In the project's **Settings**, choose the runtime **Docker Compose file from the repository**.
2. If the file is not in the root, set its path.
3. Name the service that gets web traffic. Not needed when there is only one service, or one called `web`.
4. Build and deploy.

## What RootAdmin checks

Before anything runs, RootAdmin reads the file and **refuses**:

- privileged services, extra capabilities and devices,
- host folders (bind mounts) and the Docker socket,
- host networking,
- `env_file` and `include`.

Then it adjusts the stack so it fits the server:

- Services with a `build:` section are built; others are pulled and pinned to what was pulled.
- Every service gets the project's environment variables, its memory and CPU limits, `no-new-privileges`, and the hosting customer's resource slice.
- Only the web service is published, on a loopback port behind Caddy.
- Named volumes become `ra-vol-<project>-<volume>` and keep their data across deploys.

## How deploys work

Because volumes hold state, a stack runs **one copy, in production only**. A deploy stops the old stack before starting the new one. Deleting the project stops it everywhere; its volumes stay unless you tick **Also delete its data volumes**.
