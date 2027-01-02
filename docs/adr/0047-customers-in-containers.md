# 0047. Customers in containers (opt-in)

Date: 2026-12-20
Status: Accepted

## Context

The owner chose "Native first, containers opt-in" for customer isolation. ADR 0046 gave
every customer a resource slice. Some providers also want each customer's code in
containers, and add-ons kept apart: until now every app and add-on joined one shared
Docker network, so one customer's container could connect to another customer's
database (passwords still protected it, but nothing else did).

## Decision

- A customer has an **isolation** setting: `native` (default) or `container`, changed by
  admins with `customer.isolation.set`. Resellers and customers cannot change it.
- **container** means:
  - every build of the customer's projects uses Docker, whatever the project's runtime
    setting;
  - jobs carry `tenant.network`, and the agent puts the customer's app containers,
    workers, cron jobs and add-ons on `ra-net-<id>`, a bridge network of the customer's
    own, instead of the shared `rootadmin` network. Docker keeps bridge networks from
    reaching each other, so only the customer's own containers can reach its add-ons;
  - everything stays in the customer's slice (ADR 0046).
- The change applies on each project's next build and deploy. It is refused while the
  customer has add-ons, which cannot move between networks. The result lists the
  customer's servers that do not have Docker yet.
- The agent finds an add-on's address on whichever network it joined, so add-on and
  bucket backups work for both.

## Consequences

- Providers can offer container isolation per customer without making Docker part of
  every install.
- Not covered: a separate Docker daemon or user namespace per customer, and moving
  add-ons between networks.
