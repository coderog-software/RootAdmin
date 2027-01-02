---
title: Updating RootAdmin
description: Update to the newest release of your channel, switch channels, check for updates and roll back.
group: Guides
order: 90
---

RootAdmin updates with one command on the panel's server:

```sh
sudo rootadmin-update                  # newest release of your channel
sudo rootadmin-update --check          # only tell me (exit code 10 when there is one)
sudo rootadmin-update --channel beta   # switch to beta and update
sudo rootadmin-update --version 0.2.0  # a specific release, also to go back
```

## Channels

| Channel | Follows |
| --- | --- |
| `stable` | Releases like `v0.2.0` |
| `beta` | Also pre-releases like `v0.3.0-beta.1` |

## What an update does

1. Downloads the new panel bundle and agent and checks the release's signature and `SHA256SUMS`. Nothing is installed without a good signature.
2. Unpacks the panel next to the running one.
3. Stops the panel and copies its SQLite database to `/var/lib/rootadmin/backups`.
4. Switches `current` to the new release and starts it.
5. If the panel does not answer within three minutes, puts back the database, the old release and the old agent.

The three newest releases are kept. With Postgres (several panels), back the database up yourself first.

## From the panel

**Settings → Updates** shows the newest release of your channel with its notes, and updates with one click. Panels that run on Postgres update by command line for now.

## Agents on other servers

Agents on [servers you added](/docs/add-a-server/) follow the panel's version by themselves. They check the release's signature too, and go back to the version before if the new one cannot reach the panel.

## Coming from 0.1.0-beta.3 or older

Those releases did not check signatures, so update them soon. Your first update to 0.1.0-beta.6 or later installs the updater that does.

## Stay informed

Follow releases on the [changelog](/changelog/) or GitHub's [releases feed](https://github.com/coderog-software/RootAdmin/releases.atom).
