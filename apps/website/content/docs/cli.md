---
title: CLI
description: The zero-dependency rootadmin command line: log in once, list servers, run any operation and watch approvals.
group: Guides
order: 80
---

`rootadmin` is a small command-line client with **no dependencies**. It needs Node.js 22 or newer and talks to the same REST API and operations as the panel.

## Install

The CLI lives in the RootAdmin repository under `packages/cli`:

```sh
git clone https://github.com/coderog-software/RootAdmin.git
cd RootAdmin/packages/cli
npm link        # puts "rootadmin" on your PATH
```

## Log in

Create a token under **Settings → API tokens** with the scopes you need, then:

```sh
rootadmin login --url https://panel.example.com   # the token is read without echo
```

The login is saved to `~/.config/rootadmin/config.json` (mode 0600). In CI, set `ROOTADMIN_URL` and `ROOTADMIN_TOKEN` instead.

## Use it

```sh
rootadmin servers                                  # servers and their status
rootadmin catalog                                  # operations this token may run
rootadmin run server.service.status serverId=<id> service=nginx
rootadmin ops --status awaiting_approval           # requests waiting for a person
```

`rootadmin run <operation> key=value ...` runs any operation from the catalog. The CLI waits for the result and prints it; operations that need approval stay waiting until an admin decides.

## In CI

Deploy from a pipeline after your tests pass:

```sh
export ROOTADMIN_URL=https://panel.example.com
export ROOTADMIN_TOKEN=$ROOTADMIN_DEPLOY_TOKEN
rootadmin run project.build projectId=<id>
```

Give CI its own token, or better, its own [AI agent](/docs/ai-agents-and-mcp/) with a policy that allows only the operations it needs.
