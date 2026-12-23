# 0049. Updates of the panel and its agents

Date: 2026-12-23
Status: Accepted

## Context

ADR 0041 gave the panel's server `rootadmin-update`. Before a stable release people need to
hear about updates in the panel, start them there, and have agents on other servers keep up,
without the panel (an unprivileged, sandboxed process) gaining a way to run code as root.

## Decision

- **A version is all the panel can ask for.** The agent jobs `panel.update` and
  `agent.update` carry a version number and nothing else. The root side downloads that
  official release itself, checks it against `SHA256SUMS`, and refuses versions that are not
  newer. A panel that was broken into can at most install a newer official release. Going back
  is only possible on the server, with `rootadmin-update --version`.
- **The panel's own server.** Its agent starts `rootadmin-update` in a transient systemd unit,
  because the update stops both panel and agent. The updater writes its state to
  `/etc/rootadmin/update-status` (root-owned, world-readable). The `panel.update` operation is
  idempotent: the restart interrupts it, and whichever panel comes up, new or rolled back,
  finishes it from that file. It does not start while other operations run.
- **The updater undoes everything after the switch began**, whatever failed: a migration, a
  crash loop, a full disk. The database copy includes SQLite's journal files. Going forward,
  the new release's own updater takes over, so a release can bring its own upgrade steps.
- **The channel** lives in `/etc/rootadmin/release` only. The panel reads it, and changes it
  through the agent (`panel.channel`). Agents follow the panel, so there is one channel for
  all servers. Changing it never moves to an older version.
- **Agents on other servers** replace their own binary and exit; systemd starts the new one.
  Before the swap the new binary must read this server's configuration (`check`). After it,
  the agent is on trial: it goes back to the previous binary after three starts or five
  minutes without a good heartbeat. An agent offers this only under systemd with
  `Restart=always`. The scheduler updates three agents a minute, skips busy ones and retries a
  server after six hours. `"updates": {"disabled": true}` in `agent.json` turns it off.
- **Checks** ask GitHub's public releases list twice a day, with a fixed user agent and nothing
  about the panel. They can be turned off, or pointed at a mirror (`UPDATE_API_URL`). Release
  notes are shown as plain text.
- **The panel is never updated without someone asking.**
- **Every release is upgraded to before it is published.** `upgrade-check` installs the newest
  published release (and the newest stable one), makes data in it, then updates with its own
  updater, from the panel, and into a release with a broken migration. Data must survive all
  three, and a second agent must follow.

## Consequences

- 0.1.0-beta.1 knows none of this: its panel is updated once from the command line, and its
  agents on other servers are replaced once by hand.
- Panels on Postgres get the notice and the command, not the button: the updater does not back
  Postgres up, and several panels have to move together.
- Trust is HTTPS to GitHub plus checksums from the same release, as for the installer. Signing
  releases with a key kept outside GitHub would be the next step.
- The settings `updates` in `agent.json` are unknown to 0.1.0-beta.1: remove them before going
  back to it.
