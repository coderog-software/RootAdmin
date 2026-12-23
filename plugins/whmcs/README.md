# RootAdmin for WHMCS

A WHMCS provisioning module: each WHMCS service becomes a RootAdmin customer (or reseller).
See ADR 0033.

## Install
1. Copy `modules/servers/rootadmin` to `<whmcs>/modules/servers/rootadmin`.
2. In RootAdmin, sign in as an admin and create an API token (Settings > API tokens) with the
   scopes `customers:write` and `customers:read`.
3. In WHMCS, add a server (System Settings > Servers): module **RootAdmin**, hostname = your
   panel's hostname, **Secure** on, and the token in **Password**. Use *Test Connection*.
4. On each product (Module Settings): **Package** = a RootAdmin package name, **Account type**
   = customer or reseller.

## What it does
| WHMCS | RootAdmin |
| --- | --- |
| Create | `billing.account.set`: account `whmcs:<service id>` on the package, one person who signs in with the client's email (and the WHMCS password if it has 12+ characters) |
| Suspend / Unsuspend | suspends or starts the sites (a reseller: all its customers) |
| Terminate | suspends, turns off people, marks terminated. **Data is kept**: staff delete projects and add-ons in RootAdmin |
| Change Package | moves the account to the product's package |
| Change Password | sets the person's password (12+ characters) |
| Log in to control panel | a sign-in link that works once within 60 seconds; two-factor still applies |
| Client area / admin tab | status, package and usage |

## Limits
- One email signs in to one account, so a client with two services needs two emails.
- No disk or bandwidth usage sync.
