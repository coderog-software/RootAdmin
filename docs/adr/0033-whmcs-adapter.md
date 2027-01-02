# ADR 0033: WHMCS adapter (M17 part 4)

- Status: proposed (2026-12-18)

## Context
Hosting providers bill with WHMCS. A WHMCS provisioning module is PHP that runs inside WHMCS
and calls the panel when a service is created, suspended, unsuspended, terminated, upgraded or
has its password changed, and when the client clicks "log in to control panel". The panel
already had customers, resellers, packages and an operations API with admin tokens.

## Decision
- **Accounts are named by WHMCS**: the billing reference `whmcs:<service id>` (stored as the
  customer's or reseller's `externalRef`). WHMCS never stores panel ids. Only the provider's
  own customers and resellers are reachable by reference, never a reseller's customers.
- **Billing operations** (`billing.account.set/get/suspend/unsuspend/terminate/password`)
  run through the normal operation engine, so they are audited, need an admin token with
  `customers:write` (`customers:read` for `get`), and passwords are sealed in stored input.
  `set` creates or updates the account on a provider package named by WHMCS and creates its
  one person (role customer or reseller). An email that already signs in anywhere is refused,
  so a billing system can never take over a staff account.
- **Termination keeps data.** It suspends the sites, turns off the account's people, cancels
  their invites and marks the account `terminated`; projects, add-ons and data stay until
  staff delete them in the panel. A WHMCS cron or a mistaken click cannot wipe databases.
- **`?wait=N`** (up to 30 s) on `POST /api/v1/operations` returns the finished operation in
  one round trip, which WHMCS module calls need.
- **One-click sign-in** (owner's choice): `POST /api/v1/billing/login-links` returns a link
  that works once, within 60 seconds, for the account's person only (never staff, never a
  terminated account). Only a SHA-256 of the token is stored. Opening the link shows a
  "Continue" page; only the POST uses it, so link previews cannot spend it, and a conditional
  update makes concurrent uses fail. Two-factor still applies. It is not an operation
  because operation results are stored and shown.
- **The module** (`plugins/whmcs/modules/servers/rootadmin`) is one PHP file plus a
  template, with no dependencies beyond curl and json. It verifies TLS, keeps the token in
  the server's (encrypted) Password field, and masks the token, passwords and sign-in links
  in the WHMCS module log.
- No new panel dependencies.

## Consequences
- One person per account, and an email can sign in to only one account, so a WHMCS client
  with two RootAdmin services needs two emails for now.
- WHMCS-generated passwords shorter than 12 characters are not sent; those clients sign in
  by link (or WHMCS sets a longer one with Change Password).
- No disk or bandwidth usage sync yet (RootAdmin has no disk quotas).
