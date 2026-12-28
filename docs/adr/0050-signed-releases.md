# 0050. Signed releases

Date: 2026-12-28
Status: Accepted

## Context

Servers update as root from GitHub releases, checked against a `SHA256SUMS` from the same
place (ADR 0049). Whoever takes over the GitHub account or the Release workflow could replace
both and reach every installed server.

## Decision

- **`SHA256SUMS` is signed** with ECDSA P-256 over SHA-256, as `SHA256SUMS.sig`. The file names
  in it carry the version, so the signed list of one release cannot stand in for another.
- **The key is on a maintainer's computer only**, encrypted with a passphrase. GitHub and CI
  never have it. The Release workflow makes a draft; `scripts/sign-release.sh` checks that the
  workflow built it from the commit of the maintainer's own tag (build provenance), signs and
  publishes it.
- **`install.sh`, `rootadmin-update` and the agent carry the public keys** and refuse everything
  else. There is a list, so a release signed with the old key can bring the next one. CI checks
  that the three lists are the same, and a tag without a key does not build.
- **P-256 and openssl**, because macOS's own openssl can sign with it, every supported server
  has a tool to check it, and Go's standard library verifies it. No new dependency.
- **Root on the server can name other keys** (`ROOTADMIN_RELEASE_KEYS`, `updates.release_keys`),
  for people who sign their own builds and for CI, which signs with a key made for each run. The
  panel cannot.
- Going back to a release from before signing needs `--unsigned` on the server's command line.
  It is refused for every newer version.

## Consequences

- Publishing takes one more step, on the maintainer's computer.
- If the key is lost, installed servers accept no further update: each needs the new installer
  run by hand. Keep an offline copy.
- The first install still trusts the `install.sh` it downloads over HTTPS.
- 0.1.0-beta.3 and older do not check signatures. Their update to the first signed release
  hands over to that release's updater, which does.
- The container image and the Terraform provider archives have build provenance; the archives
  are also covered by `SHA256SUMS`. The image is not signed with this key.
- The first key was replaced on the day it was made, before it signed anything: its encrypted
  file had been pasted into a chat. 0.1.0-beta.4 was built for that key and never published, so
  0.1.0-beta.5 is the first signed release.
