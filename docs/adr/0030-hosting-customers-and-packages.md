# ADR 0030: Hosting customers and packages (M17 part 1)

- Status: proposed (2026-12-13)

## Context
Hosting providers and agencies run sites for their own customers. They need to limit what
each customer uses, see it, and stop a customer's sites when billing says so, without
giving that customer access to RootAdmin yet. The user chose to keep customer sign-in for
a later part, so isolation can be tested on every page, API and MCP path on its own.

## Decision
- **Packages** set limits, each optional: projects, production copies, live previews,
  add-ons, memory (MB) and CPUs. Memory and CPUs count every running container (production
  copies, workers, previews) at its limit, plus add-ons' memory. Each package also sets the
  limit a new project or add-on starts with, and a customer's project must always keep a
  memory and CPU limit, so the totals hold.
- **Customers** own projects and add-ons (`customer_id`; null = the provider's own, with no
  limits). `externalRef` holds the billing system's id (e.g. a WHMCS service id), unique.
- **Limits are checked in the operations that create or grow something:** `project.create`
  and `addon.create` (with `customerId`), `project.customer.set`, `project.scale`,
  `project.configure`, `project.process.set` (new worker) and preview deploys (new branch).
  Only what grows is checked, so a customer over its package after a downgrade can still
  shrink. Filing something under a customer needs the admin role and, for tokens,
  `customers:write`: a new `authorize` hook on operations checks this when the request is
  made, since role and scopes are only known then.
- **Add-ons link only within one owner**: a customer's database never links to another
  customer's or the provider's project, and the reverse.
- **Suspension** (`customer.suspend`, high risk) stops every container of the customer's
  projects and sends their hostnames to a fixed 503 "unavailable" page served by Caddy
  (`suspended` on the route; the app is not reached and no filters run). Builds, deploys,
  wakes and cron jobs are refused or skipped while suspended. Records, data and add-ons
  are kept; add-ons keep running (they are only on the private network).
  `customer.unsuspend` starts every deployment again, workers included, each passing its
  health check first.
- Customers and packages are admin-only (contact details), with new scopes
  `customers:read` and `customers:write` that only admins can grant.

## Consequences
- Domains are not counted: each project has one production domain and generated previews.
- Disk is not limited yet; Docker volumes have no portable quota.
- Next parts: customer sign-in limited to its own projects, resellers and white-label,
  then the WHMCS adapter on top of these operations.
