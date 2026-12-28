#!/bin/sh
# Installs an older release on this throwaway machine and takes it through
# scripts/ci/upgrade-check.mjs. Run as root from the repository root:
#   upgrade-check.sh OLD NEW WWW
# WWW holds v<OLD>/ and v<NEW>/ as published. Two more releases are made from
# NEW: one with a higher version, and one whose panel cannot start.
set -eu
OLD=$1 NEW=$2 WWW=$3
NEXT=999.0.1-beta.0
BROKEN=999.0.2-beta.0
ARCH=amd64

repack() { # version, and "broken" for a panel that cannot start
  v=$1
  d="$WWW/v$v"
  t=$(mktemp -d)
  mkdir -p "$d"
  tar -xzf "$WWW/v$NEW/rootadmin-panel_${NEW}_linux_$ARCH.tar.gz" -C "$t"
  echo "$v" > "$t/app/apps/panel/version"
  if [ "${2:-}" = broken ]; then
    # Fails after it has changed the database, like a bad migration would.
    cat > "$t/app/apps/panel/database/migrations/9999999999999_broken.js" <<'JS'
import { BaseSchema } from '@adonisjs/lucid/schema'
export default class extends BaseSchema {
  static disableTransactions = true
  async up() {
    this.schema.raw("update users set email = 'broken@example.com'")
    this.schema.raw('select * from no_such_table')
  }
}
JS
  fi
  tar -C "$t" -czf "$d/rootadmin-panel_${v}_linux_$ARCH.tar.gz" .
  rm -rf "$t"
  (cd agent && CGO_ENABLED=0 go build -trimpath -ldflags="-s -w -X main.version=v$v" \
    -o "$d/rootadmin-agent_${v}_linux_$ARCH" ./cmd/rootadmin-agent)
  cp "$WWW/v$NEW/rootadmin-update" "$d/"
  (cd "$d" && sha256sum -- * > SHA256SUMS)
}
WWW=$(cd "$WWW" && pwd)
repack "$NEXT"
repack "$BROKEN" broken
CHECK_KEY=$(sh scripts/ci/sign-for-checks.sh "$(mktemp -d)/key.pem" "$WWW/v$NEW" "$WWW/v$NEXT" "$WWW/v$BROKEN")
# The published release is signed with the real key.
ROOTADMIN_RELEASE_KEYS="$(sh scripts/ci/release-keys.sh) $CHECK_KEY"
export CHECK_KEY ROOTADMIN_RELEASE_KEYS

(cd "$WWW" && exec python3 -m http.server 8000 --bind 127.0.0.1 >/dev/null 2>&1) &
sleep 1
export ROOTADMIN_DOWNLOAD_BASE=http://127.0.0.1:8000
channel=stable
case "$OLD" in *-beta.*) channel=beta ;; esac
ROOTADMIN_SKIP_PORT_CHECK=$(sh scripts/ci/free-443.sh held)
export ROOTADMIN_SKIP_PORT_CHECK
sh "$WWW/v$OLD/install.sh" --domain panel.localhost --version "$OLD" --channel "$channel"
sh scripts/ci/free-443.sh

export NEW NEXT BROKEN
exec node scripts/ci/upgrade-check.mjs
