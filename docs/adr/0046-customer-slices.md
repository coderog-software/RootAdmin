# 0046. Customer isolation: one systemd slice per customer

Date: 2026-12-19
Status: Accepted

## Context

Hosting customers (ADR 0030) have packages with total memory and CPU, but the panel only
enforced them when projects were changed: nothing on the server stopped one customer's
processes from using more than the package together. The owner chose "Native first,
containers opt-in": isolate customers without Docker by default, and offer a container
per customer only where Docker is on (a later change).

## Decision

- **Users stay per project.** Every native project already runs as its own Linux user
  with its own 0700 folders (ADR 0042), which separates customers from each other and
  from the provider's projects. That is kept: it is stricter than one user per customer.
- **One slice per customer.** Jobs for a customer's project or add-on carry
  `tenant: {id, memoryMb, cpus}` (the customer id's first 16 hex characters and the
  package's totals). The agent writes `ra-tenant-<id>.slice` with `MemoryMax`,
  `MemorySwapMax=0`, `CPUQuota` and `TasksMax` (1,024 per CPU, at least 256, at most
  8,192), reloads systemd when it changed, and puts everything of that customer in it:
  native app copies and workers (`Slice=`), native builds and cron jobs
  (`systemd-run --slice`), and Docker containers, builds and add-ons
  (`--cgroup-parent`). systemd nests all of them under `ra-tenant.slice`.
- A package with no limit still gets a slice (only the process cap), so per-customer
  usage can be read from one cgroup later.
- Projects and add-ons of no customer are unchanged and carry no tenant.

## Consequences

- A customer can never use more memory, CPU or processes than the package allows, across
  all of their sites, builds, jobs and databases, even when each project's own limits
  are unset.
- Disk quotas are not covered (they depend on the file system) and stay for later.
- Coming next: a container per customer when Docker is on, and Docker Compose apps.
