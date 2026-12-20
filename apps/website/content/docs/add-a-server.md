---
title: Add a server
description: Enroll more servers with the RootAdmin agent, and choose what each one may do.
group: Getting started
order: 3
---

The server you installed RootAdmin on is already enrolled. To deploy to more machines, run the **agent** on each of them. The agent is a single static Go binary that connects out to your panel over HTTPS. It never opens a port, so servers behind NAT work too.

## 1. Create an enroll code

In the panel, open **Servers** and add a server. RootAdmin shows a command with a one-time **enroll code**. The code works once and expires after 24 hours.

## 2. Install the agent binary

Download the agent for your release and architecture from the [install page](/install/#downloads) (or the GitHub release), check it, and put it in place:

```sh
VERSION=0.1.0-beta.1   # the version your panel runs
ARCH=amd64             # or arm64
curl -fsSLO https://github.com/coderog-software/RootAdmin/releases/download/v$VERSION/rootadmin-agent_${VERSION}_linux_${ARCH}
curl -fsSLO https://github.com/coderog-software/RootAdmin/releases/download/v$VERSION/SHA256SUMS
grep " rootadmin-agent_${VERSION}_linux_${ARCH}\$" SHA256SUMS | sha256sum -c -
sudo install -m 0755 rootadmin-agent_${VERSION}_linux_${ARCH} /usr/local/bin/rootadmin-agent
```

## 3. Enroll and run

```sh
sudo rootadmin-agent enroll --url https://panel.example.com --code rae_...
```

`enroll` writes `/etc/rootadmin/agent.json` and the server's credential (both mode 0600). Then run the agent as a systemd service, the same way the installer does on the panel's server:

```sh
sudo tee /etc/systemd/system/rootadmin-agent.service >/dev/null <<'UNIT'
[Unit]
Description=RootAdmin agent
After=network-online.target
Wants=network-online.target

[Service]
ExecStart=/usr/local/bin/rootadmin-agent run --config /etc/rootadmin/agent.json
Restart=always
RestartSec=5

[Install]
WantedBy=multi-user.target
UNIT
sudo systemctl daemon-reload
sudo systemctl enable --now rootadmin-agent
```

The server appears as **online** in the panel within seconds.

## 4. Choose what the agent may do

The agent's own `agent.json` is the final word: whatever the panel asks, the agent only does what this file allows. Useful switches:

| Setting | What it allows |
| --- | --- |
| `allowed_services` | Services the panel may restart, for example `["nginx"]` |
| `edge.caddy_admin_url` | Domains with automatic HTTPS through a local Caddy (`http://127.0.0.1:2019`) |
| `builds.enabled` | Building and deploying projects on this server |
| `docker.manage` | Installing Docker from the panel |
| `firewall.enabled` | Managing ufw rules from the Security centre |
| `fleet.enabled` | Joining the WireGuard mesh for multi-server projects |

See the [agent reference](/docs/reference/agent/) for every setting.

## Turn on mutual TLS

For extra protection, the panel can require mutual TLS from agents, with certificates pinned on both sides and renewed automatically. See [Security](/docs/security/#agent-mutual-tls).
