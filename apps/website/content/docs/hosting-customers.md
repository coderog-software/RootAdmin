---
title: Hosting customers and resellers
description: Sell hosting with packages, customer portals, per-customer isolation, resellers and white label.
group: Guides
order: 60
---

## Packages

A package sets the limits for a customer. Open **Customers** and add a package. Leave a field empty for no limit:

| Limit | Meaning |
| --- | --- |
| Most projects | Projects the customer can have |
| Most production copies | Copies across all their projects |
| Most previews | Live branch previews |
| Most add-ons | Databases and buckets |
| Memory and CPUs | Totals for everything they run |
| Per-copy memory and CPU | Limits applied to each copy |

Limits are checked by the operation engine on every request, wherever it comes from.

## Customers

Add a customer with a name, package, contact email and an optional billing reference (such as a WHMCS service id). File projects and add-ons under them, or create them with the customer chosen. The customer page shows usage against the package.

**Suspend** a customer (with a reason) and their sites show an "unavailable" page and their workers stop; add-ons keep running. **Unsuspend** brings everything back.

## Isolation

Each customer's processes share one **systemd slice** capped at their package's memory, CPU and process totals, whether they run natively or in containers. Each project also runs as its own Linux user.

With Docker on, an admin can put a customer **in containers** from the customer's page: their projects then build and run in Docker, on a private network only that customer's containers and add-ons share.

## The customer portal

Invite people to a customer from its page. They sign in at `/portal` and see only their own projects and add-ons. They can build, deploy, scale, change variables, workers and cron jobs, and link their databases, but cannot use API tokens, MCP, SSO settings or the copilot. Every route is default-deny for customers, and the test suite walks every route to prove it.

## Resellers

A reseller runs their own customers under packages they define, on servers you assign them:

1. Open **Resellers** and add one, optionally with a package that caps all its customers together.
2. Assign servers they may create projects on.
3. Invite their people. They sign in at `/reseller`.

Resellers prove a domain is theirs before using it: a TXT record `_rootadmin-challenge.<host>` with the value `rootadmin-verify=<token>`. Suspending a reseller suspends its active customers too.

## White label

Under **Settings → Branding**, set your brand name, colour, logo (PNG, JPEG or WebP up to 64 KB), support email and link. Resellers set their own brand for their customers.

## Billing

Connect WHMCS to create, suspend and terminate accounts automatically: see [WHMCS](/docs/billing-whmcs/).
