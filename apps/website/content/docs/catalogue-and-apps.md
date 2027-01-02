---
title: Catalogue and one-click apps
description: Start a project from a starter template, or deploy WordPress, Ghost, n8n, Uptime Kuma or Gitea in one step.
group: Guides
order: 13
---

The **Catalogue** creates everything a project needs in one step: the project, its add-ons, the links between them and the variables they use. Then it builds and deploys.

## Starter templates

Starters are built from the `templates/` folder of the RootAdmin repository (Laravel from `laravel/laravel`), so you can read or fork them:

| Template | What you get |
| --- | --- |
| Static site | Plain HTML served by Caddy |
| Node.js | A minimal Node.js server |
| Node.js and PostgreSQL | A Node.js app with a linked Postgres database |
| Next.js | A Next.js app |
| React (Vite) | A single-page app built with Vite |
| PHP | A plain PHP site |
| Laravel | Laravel 13 with its database |

Pick a template, a name and a server, and deploy. The build starts straight away.

## One-click apps

Apps run a pinned, allow-listed image with a data volume. No code to build:

| App | What it is |
| --- | --- |
| WordPress | Blog and CMS |
| Ghost | Publishing platform |
| n8n | Workflow automation |
| Uptime Kuma | Status pages and monitoring |
| Gitea | Self-hosted Git |

Apps can take a production domain straight away. They run one copy in production only, so builds, previews, scaling, extra servers, workers and cron jobs do not apply to them. The agent only runs images on its own allow-list: the panel names the app, never the image.

> Templates with add-ons, and all apps, need Docker on the server.

## From the API or an AI agent

```sh
rootadmin run catalogue.list
rootadmin run template.deploy templateId=wordpress name=blog serverId=<id> productionDomain=blog.example.com
```
