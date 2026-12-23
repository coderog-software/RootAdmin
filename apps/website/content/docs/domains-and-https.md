---
title: Domains and HTTPS
description: Point a domain at a project or any app on your server and get automatic HTTPS from Caddy.
group: Guides
order: 10
---

Every server RootAdmin manages runs **Caddy** as its edge. Caddy gets and renews certificates from Let's Encrypt (or ZeroSSL) by itself, redirects HTTP to HTTPS, and staples OCSP. The agent drives Caddy through its admin API on loopback, so there are no config files to edit.

## A project's domains

The easiest way is from the project's **Settings**:

- **Production domain**, for example `www.example.com`, serves the production deployment.
- **Preview domain**, for example `preview.example.com`, gives each branch `<branch>.preview.example.com`.

Point the DNS first:

| Record | Name | Value |
| --- | --- | --- |
| `A` | `www.example.com` | your server's IPv4 address |
| `AAAA` | `www.example.com` | its IPv6 address, if it has one |
| `A` | `*.preview.example.com` | the same address, for branch previews |

The certificate is issued on the first request after DNS resolves. If you use a CDN or proxy in front (such as Cloudflare's orange cloud), turn it off until the first certificate is issued, or use DNS only.

## Any app on the server

The **Domains** page routes a hostname to any address on the server itself or on a private network, for example an app you run outside RootAdmin on `127.0.0.1:8080`. Upstreams must be loopback or private addresses, checked by both the panel and the agent, so the edge can never become an open proxy.

From an AI agent or the CLI, the same thing is the `domain.attach` operation:

```sh
rootadmin run domain.attach serverId=<id> hostname=app.example.com upstream=127.0.0.1:8080
```

`domain.check` reports the certificate Caddy serves: issuer, expiry and whether the chain verifies.

## Protect a domain

From the Security centre you can add per-domain allow and deny lists, blocked paths, a request body limit, security headers and a per-address rate limit that bans abusive clients for a while. See [Security](/docs/security/#edge-protection).

## Domains on extra servers

The panel's own server gets Caddy from the installer. On a server you [added yourself](/docs/add-a-server/), install Caddy, run it with its API config (`caddy run --resume`, the `caddy-api` unit) and set `edge.caddy_admin_url` to `http://127.0.0.1:2019` in `agent.json`.
