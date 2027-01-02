---
title: Quick start
description: Install RootAdmin on a fresh server, create the owner account and look around, in about ten minutes.
group: Getting started
order: 2
---

## What you need

- A fresh server running **Debian 12 or 13**, or **Ubuntu 22.04, 24.04 or 26.04**, on amd64 or arm64, with systemd.
- A domain name for the panel, for example `panel.example.com`, with an `A` (and `AAAA`, if you use IPv6) record pointing at the server.
- Ports **80** and **443** open to the internet, so Caddy can get a certificate.
- Root access over SSH.

## 1. Run the installer

```sh
curl -fsSL https://rootadmin.io/install.sh \
  | sudo sh -s -- --channel beta --domain panel.example.com --email you@example.com
```

While RootAdmin is in beta, keep `--channel beta`. Add `--with-docker` if you already know you want containers, databases or catalogue apps on this server; you can also install Docker later from the panel.

The installer:

1. downloads the panel bundle and the agent for your release and checks the release's signature and `SHA256SUMS`,
2. installs Caddy (checked against its published checksum),
3. creates the `rootadmin`, `rootadmin-caddy` and agent services, each with its own system user and systemd sandboxing,
4. enrolls the agent with the panel over loopback, so this server is ready to deploy to,
5. prints a **one-time setup link**.

## 2. Create the owner account

Open the setup link from the installer's output. It creates the first account, the **owner**. Anyone who finds the panel without the link sees a locked page.

Lost the link? Read it again on the server:

```sh
sudo cat /etc/rootadmin/setup-link
```

Choose a strong password (12 to 128 characters), then turn on two-factor sign-in under **Settings → Security**.

## 3. Keep your APP_KEY safe

The installer generated `APP_KEY` in `/etc/rootadmin/panel.env`. It encrypts secrets, environment variables and backups. **Copy it somewhere safe now**: without it, encrypted data cannot be read after a rebuild.

```sh
sudo grep APP_KEY /etc/rootadmin/panel.env
```

## 4. Look around

- **Servers** shows the server you installed on, its metrics, Docker status and security score.
- **Catalogue** deploys a starter template or an app in a few clicks.
- **Projects** is where you connect Git repositories.
- **Settings → Team** invites people; **AI agents** creates tokens for AI tools.

## Next steps

- [Deploy your first project](/docs/first-deploy/)
- [Add more servers](/docs/add-a-server/)
- [Install reference](/docs/reference/install/) for every option and file path
