# ADR 0012: Databases and storage as agent-managed containers

- Status: proposed (2026-12-12)

## Context
Module M10 adds one-click PostgreSQL, MySQL/MariaDB, Redis and S3-compatible storage,
with connection details injected into apps. It must stay secure and light: no new
dependencies, nothing new exposed to the internet, and no free-form Docker access for
the panel.

## Decision
- **Fixed table in the agent.** The panel sends only a kind, a version and the
  credentials it generated. The agent maps them to an image, port, data path and start
  command from its own table (`internal/addon`). Supported: PostgreSQL 18/17/16 (alpine),
  MySQL 8.4, MariaDB 11.8, Redis 8, Valkey 8 and S3 storage.
- **S3 storage is Garage** (`dxflrs/garage`, about 20 MB). MinIO stopped shipping
  community images and was archived; SeaweedFS (1.1 GB image) and RustFS (500 MB) are much
  heavier, and SeaweedFS's all-in-one mode exposes unauthenticated filer and master APIs.
  Garage runs single-node with RPC bound to the container's loopback. The agent sets up the
  layout, imports the app's key, creates the bucket and grants the key, through the Garage
  admin API with a per-add-on admin token. This setup can be repeated safely.
- **Private network, nothing published.** Add-ons and app containers join one user-defined
  bridge network, `rootadmin`. An add-on is reachable as `ra-addon-<slug>:<port>` from apps
  on the same server only. No host port is published, not even on loopback.
- **Readiness is a TCP connect** to the container's address on that network. PostgreSQL,
  MySQL and MariaDB only listen on TCP once their first-run setup is done, so this covers
  initialisation without `docker exec`.
- **Credentials**: random hex secrets, stored encrypted with APP_KEY, sent to the agent in
  sealed job arguments, and handed to Docker through a short-lived 0600 env file. Redis and
  Valkey read the password from that env through a fixed `sh -c`, so it never appears in
  Docker's own arguments.
- **Data**: a named volume per add-on (`ra-addon-<slug>-data`). Restarting or recreating
  the container keeps the volume. Deleting an add-on keeps the volume unless the admin also
  ticks "delete all data".
- **Links**: connecting an add-on to a project (same server only) adds `DATABASE_URL`,
  `REDIS_URL` or `S3_*` variables, with an optional prefix, from the next deploy. A variable
  the project sets itself wins over these. Two links that would produce the same variable
  are refused.
- **Who can do what**: members create, restart and link add-ons. Deleting needs an admin
  and counts as high risk, so AI agents need approval. Showing credentials is admin-only
  and recorded in the audit trail. A new token scope, `databases:write`, covers it all.

## Consequences
- No new dependencies in the panel or the agent. Add-ons use the same `builds.enabled`
  switch as builds and deploys, because all of them need Docker.
- Changing a password after the first start is not supported yet: the images only read
  credentials on first initialisation. Rotation, backups (M12) and major-version upgrades
  come later.
- Running the same container again is idempotent: a container that is already running
  the expected image is left alone.
