# ADR 0032: Resellers and white-label (M17 part 3)

- Status: proposed (2026-12-14)

## Context
Hosting providers sell through resellers: a reseller has its own customers, sells its own
packages under its own brand, and must never see the provider's other resellers, customers or
servers. The owner chose that resellers also create projects for their customers, on servers
the provider assigns, with domains they prove they control.

## Decision
- **Resellers are records** (`resellers`) managed by admins: name, contact, a **pool package**
  that caps the total of all its customers, status, and brand. Reseller people are users with
  `reseller_id` and the role `reseller`, which is outside the staff role ladder, invited from
  the reseller's page.
- **Same default-deny gate as customers.** `customerGate` lets reseller people reach only a
  named list (`RESELLER_ROUTES`): `/reseller` pages, the customer and project pages under it,
  the operation route, their own profile and security, and sign-out. No API tokens, MCP, SSO
  or copilot. A test walks every route as a reseller.
- **Operations: allow-list with ownership** (`app/operations/reseller_access.ts`). Resellers
  may manage their own packages and customers (including suspend), invite their customers'
  people, set their brand, claim domains, and run the customer project operations plus
  `project.create` (customer required, on an assigned server, repository on a public host) and
  `project.delete`. Every id must belong to the reseller (through `customers.reseller_id`),
  foreign ids answer "Not found", extra fields are refused, and `resellerId` is set by the
  panel, never trusted from input.
- **Pool limits.** The usual package checks run for the customer, then the reseller's pool is
  checked for the sum of all its customers.
- **Domains need a DNS TXT proof.** A reseller claims a hostname and publishes
  `_rootadmin-challenge.<host>` = `rootadmin-verify=<token>`. Only a verified claim lets it set
  that hostname or a subdomain of it as a project domain.
- **Suspending a reseller** suspends its active customers (flagged, so unsuspend only restores
  those) and blocks all its requests. A customer can't be unsuspended while its reseller is.
- **White-label.** Admins set a panel brand (Settings > Branding); a reseller's brand (name,
  colour, logo, support email and URL) overrides it for the reseller and its customers,
  including on invite pages. Logos are PNG, JPEG or WebP only (no SVG), at most 64 KB, checked
  by magic bytes, and served from `/brand/logo[/:id]` with a fixed content type, `nosniff` and
  `default-src 'none'`.
- No new dependencies. DNS lookups use `node:dns`.

## Consequences
- Resellers can't bring their own servers yet, and their repositories must resolve to public
  addresses (a private host could be reached from the provider's network). A git token for a
  private repository on a public host is allowed.
- On SQLite the new `reseller_id` columns have no foreign key (adding one rebuilds tables that
  others reference); Postgres has them. Ownership is checked in code either way.
- Next part: the WHMCS adapter.
