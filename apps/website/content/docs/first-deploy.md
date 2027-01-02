---
title: Deploy your first project
description: Connect a Git repository, build it on your server, and get a live URL with HTTPS, previews and rollbacks.
group: Getting started
order: 4
---

A **project** links a Git repository and branch to a server. Each push builds the code on that server and, with auto-deploy on, deploys it.

## 1. Create the project

Open **Projects** and fill in **New project**:

| Field | Example |
| --- | --- |
| Name | `website` |
| Repository | `https://github.com/acme/website.git` |
| Branch | `main` (the production branch) |
| Build on server | The server to build and run it on |
| Root directory | Optional, for a folder inside a monorepo |
| Access token | Only for private repositories: a read-only token, stored encrypted |

Prefer to start from a template? The [catalogue](/docs/catalogue-and-apps/) creates the project, its database and variables for you.

## 2. Choose the runtime

In the project's **Settings**, the runtime is **Automatic** by default: RootAdmin detects the framework and runs it natively when it can.

- **Static sites** (plain HTML, Vite, Astro, Vue, React builds) are served by Caddy from disk.
- **Node.js** apps (Next.js, Nuxt, Express, any `start` script) run as systemd services on Node.js 24.
- **PHP and Laravel** run on their own PHP-FPM pool.
- **Python** (Django, FastAPI, Flask, or a `Procfile`) runs in a virtual environment under Gunicorn or Uvicorn.
- **Docker** uses your `Dockerfile`; **Docker Compose** runs your compose file (see [Docker Compose](/docs/docker-compose/)).

Set the **port** your app listens on if it is not 3000 (or 8080 for static sites), and a **health path** such as `/health`. A deploy only switches traffic once the new copy answers on it.

## 3. Build and deploy

Start a build from the project page. The build log streams live. When it finishes, deploy it to production. With **auto-deploy** on, every push to the production branch does both.

## 4. Add a domain

Set the project's **production domain**, for example `www.example.com`, and point the domain's DNS at the server. Caddy gets a certificate on the first request. See [Domains and HTTPS](/docs/domains-and-https/).

## 5. Push to deploy

The project page's **Push to deploy** card shows a payload URL and a secret. Add a push webhook in your Git host with content type `application/json`:

- **GitHub**: Settings → Webhooks → Add webhook. RootAdmin checks `X-Hub-Signature-256`.
- **Gitea and Forgejo**: Settings → Webhooks. RootAdmin checks the HMAC signature header.
- **GitLab**: Settings → Webhooks, with the secret as the token.

Now `git push` builds and deploys.

## Previews for every branch

Set a **preview domain** such as `preview.example.com` and a wildcard DNS record (`*.preview.example.com`) pointing at the server. Each push to another branch builds and deploys `<branch>.preview.example.com`. Deleting the branch stops its preview.

## Roll back or promote

The **Deployments** list keeps earlier builds. Deploying an older build is a rollback; deploying a preview's build to production is a promotion. Both are blue/green: the old copy keeps serving until the new one is healthy.
