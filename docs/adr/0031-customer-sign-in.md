# ADR 0031: Customer sign-in limited to its own projects (M17 part 2)

- Status: proposed (2026-12-13)

## Context
Part 1 let staff manage hosting customers. Customers now need to sign in and look after their
own sites (deploys, logs, environment variables, workers, cron, add-ons) without seeing
anything of the provider or of other customers. The panel was built for staff, so every page,
API route, MCP tool and operation is a path a customer account could try.

## Decision
- **Customer people are users with `customer_id` set** and the role `customer`, which is not
  in the staff role ladder, so every staff role check fails for them. They are invited from the
  customer's page (an invite carries `customer_id`), sign in with a password and may turn on
  MFA. Single sign-on is the provider's staff directory: it refuses customer accounts, and
  "require SSO" does not apply to them.
- **Default deny for pages and routes.** A `customerGate` middleware on every signed-in route
  lets a customer reach only a named list (`CUSTOMER_ROUTES`): the portal under `/portal`, the
  operation request route, their profile and security settings, and sign-out. Any other page
  redirects to `/portal`; any other method gets 403. Staff are sent away from `/portal`.
- **No tokens, no MCP, no copilot.** Customer accounts can't use API tokens (session only)
  and the MCP endpoint refuses them. The portal has no copilot drawer.
- **Operations: an allow-list with ownership.** Customers may request only the listed project
  and add-on operations, only with the listed input fields, and every project, add-on, build
  and cron job id in the input must belong to their customer; others are answered "Not
  found" so ids can't be probed. Domains, servers, secrets, backups and new projects stay
  with the provider. Package limits from part 1 still apply to every change.
- **Portal queries are scoped by customer** in the controller; a foreign id is a 404.
  Operation pages show only requests the person made.
- **Secrets:** a customer's project resolves only its own project secrets, never the
  provider's shared ones, so `${secret:NAME}` can't read provider secrets.
- Staff team pages leave customer people and their invites out; staff can turn a customer
  person off or on from the customer's page.

## Consequences
- A test signs in as a customer and walks every route in the router, so a new staff route is
  closed to customers unless it is added to `CUSTOMER_ROUTES` on purpose.
- Customers can't add domains themselves yet; staff set them.
- Next parts: resellers and white-label, then the WHMCS adapter.
