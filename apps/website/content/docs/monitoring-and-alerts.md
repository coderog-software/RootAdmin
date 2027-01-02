---
title: Monitoring and alerts
description: Server metrics, logs, uptime checks, privacy-first traffic analytics, and alerts to Slack, Discord, email or a signed webhook.
group: Guides
order: 20
---

## Server metrics

Each agent reports load, memory, disk and uptime with its heartbeat. The panel keeps the history and charts it on the server's page.

## Logs

A project's page shows **production logs** live, and each deployment and build keeps its own log. Values from the [secrets vault](/docs/environment-and-secrets/#the-secrets-vault) are masked before logs reach the browser.

## Uptime checks

Open **Monitoring** and add a check: a name, an `https://` (or `http://`) URL and how often to check. The page shows status, the last 24 hours and uptime over 24 hours and 7 days.

Checks run from the panel through an SSRF guard: by default they may only reach public addresses, so a check can never be used to probe your private network. (`MONITOR_ALLOW_PRIVATE=true` lifts that for checks inside your own network.)

## Traffic analytics

With the edge on, Caddy streams its access log to the agent on loopback. The agent turns it into per-minute counts and sends only those to the panel: requests, status codes, bytes, latency, page views, unique visitors, top paths and referrers.

It is **privacy-first**: no IP addresses, query strings or cookies are kept, and visitors are counted with a salt that changes every day. Open a project's **Traffic** page for the last hour, day, week or month.

## Alerts

Alerts have two parts: **channels** (where to send) and **rules** (what to watch).

### Channels

| Kind | What you enter |
| --- | --- |
| Slack | An incoming webhook URL |
| Discord | A webhook URL |
| Email | One address; the panel needs `SMTP_HOST` and `SMTP_FROM`, and always uses TLS |
| Webhook | Any URL. Requests are signed with `X-RootAdmin-Signature: sha256=<HMAC>` |

Use **Test** to send a test message. Webhook bodies are JSON: `{"event", "subject", "state": "firing" | "resolved" | "test", "message", "at"}`.

### Rules

| Event | When it fires |
| --- | --- |
| `server.offline` | A server stops reporting |
| `server.cpu`, `server.memory`, `server.disk` | Above a threshold you set, in percent |
| `uptime.down` | An uptime check fails |
| `deploy.failed` | A deploy fails |
| `cron.failed` | A cron job fails |
| `backup.failed` | A backup fails |
| `security.issue` | A new critical security finding |
| `security.vulnerable` | A build has known vulnerabilities |
| `customer.suspended` | A hosting customer is suspended |

Rules keep a firing state, so you get one message when a problem starts and one when it is resolved. A rule can also start a [runbook](/docs/runbooks/).
