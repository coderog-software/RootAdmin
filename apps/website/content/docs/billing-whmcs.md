---
title: WHMCS billing
description: Provision RootAdmin accounts from WHMCS products, with suspension, termination and one-click sign-in.
group: Guides
order: 61
---

The WHMCS module turns each WHMCS service into a RootAdmin customer (or reseller). It is one PHP file plus a template, in `plugins/whmcs` of the RootAdmin repository.

## Install

1. Copy `plugins/whmcs/modules/servers/rootadmin` to `<whmcs>/modules/servers/rootadmin`.
2. In RootAdmin, as an admin, create an API token (**Settings → API tokens**) with the scopes `customers:write` and `customers:read`.
3. In WHMCS, add a server (**System Settings → Servers**): module **RootAdmin**, hostname = your panel's hostname, **Secure** on, and the token in **Password**. Click **Test Connection**.
4. On each product, under **Module Settings**: **Package** = a RootAdmin package name, **Account type** = customer or reseller.

## What it does

| In WHMCS | In RootAdmin |
| --- | --- |
| Create | An account named `whmcs:<service id>` on the package, with one person who signs in with the client's email |
| Suspend, Unsuspend | Stops or starts the sites (for a reseller: all its customers) |
| Terminate | Suspends, turns off sign-in, marks the account terminated. **Data is kept** until staff delete it in RootAdmin |
| Change Package | Moves the account to the product's package |
| Change Password | Sets the person's password (12 characters or more) |
| Log in to control panel | A sign-in link that works once, within 60 seconds; 2FA still applies |

The token, passwords and sign-in links are masked in the WHMCS module log.

## Other billing systems

The module only uses public API operations, so any billing system can do the same over the [REST API](/docs/api/): `billing.account.set`, `get`, `suspend`, `unsuspend`, `terminate` and `password`, plus `POST /api/v1/billing/login-links` for one-click sign-in. Add `?wait=30` to `POST /api/v1/operations` to get the finished result in one call.

## Limits

- One email signs in to one account, so a client with two services needs two emails for now.
- Disk and bandwidth usage are not synced to WHMCS.
