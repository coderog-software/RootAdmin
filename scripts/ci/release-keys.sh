#!/bin/sh
# Prints the release keys, after checking that the installer, the updater and
# the agent carry the same ones and that each is a P-256 public key.
#   release-keys.sh [--required]     --required: fail when there are none
# shellcheck disable=SC2016 # the scripts' own text, not to be expanded
set -eu
from_script() { sed -n 's/^RELEASE_KEYS="${ROOTADMIN_RELEASE_KEYS:-\(.*\)}"$/\1/p' "$1"; }
grep -q '^RELEASE_KEYS="${ROOTADMIN_RELEASE_KEYS:-.*}"$' scripts/install.sh
keys=$(from_script scripts/install.sh)
agent=$(awk '/^var ReleaseKeys/ {on=1} on; on && /}$/ {exit}' agent/internal/update/sign.go | grep -o '"[^"]*"' | tr -d '"' | tr '\n' ' ' | sed 's/ $//')
if [ "$keys" != "$(from_script scripts/rootadmin-update)" ] || [ "$keys" != "$agent" ]; then
  echo "install.sh, rootadmin-update and agent/internal/update/sign.go have different release keys" >&2
  exit 1
fi
for key in $keys; do
  echo "$key" | openssl base64 -d -A | openssl pkey -pubin -inform DER -noout -text | grep -q 'prime256v1' ||
    { echo "not a P-256 public key: $key" >&2; exit 1; }
done
if [ "${1:-}" = --required ] && [ -z "$keys" ]; then
  echo "No release key yet: run scripts/sign-release.sh key and add its public half" >&2
  exit 1
fi
echo "$keys"
