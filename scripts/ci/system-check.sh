#!/bin/sh
# System check: RootAdmin installs and runs on this operating system. Run as
# root on a throwaway machine with systemd, from the repository root:
#   system-check.sh VERSION WWW
# WWW holds v<VERSION>/ as published.
set -eu
VERSION=$1
WWW=$(cd "$2" && pwd)
T=$(mktemp -d)
ROOTADMIN_RELEASE_KEYS=$(sh scripts/ci/sign-for-checks.sh "$T/key.pem" "$WWW/v$VERSION")
export ROOTADMIN_RELEASE_KEYS
# shellcheck disable=SC1091
(. /etc/os-release && echo "== $PRETTY_NAME, $(uname -m)")

(cd "$WWW" && exec python3 -m http.server 8000 --bind 127.0.0.1 > /dev/null 2>&1) &
SERVER=$!
trap 'kill $SERVER' EXIT
sleep 1

setup() {
  env ROOTADMIN_DOWNLOAD_BASE=http://127.0.0.1:8000 \
    ROOTADMIN_SKIP_PORT_CHECK="$(sh scripts/ci/free-443.sh held)" \
    sh "$WWW/v$VERSION/install.sh" --domain panel.localhost --version "$VERSION"
  sh scripts/ci/free-443.sh
}
# The page of the setup link, through Caddy, as a browser would ask for it.
answers() {
  i=0
  until [ "$(curl -sk -m 10 -o /dev/null -w '%{http_code}' --resolve panel.localhost:443:127.0.0.1 \
    "$(cat /etc/rootadmin/setup-link)")" = 200 ]; do
    i=$((i + 1))
    [ $i -lt 30 ] || { echo "The panel does not answer through Caddy"; exit 1; }
    sleep 2
  done
  systemctl is-active rootadmin-panel rootadmin-caddy rootadmin-agent
}

echo "== Install"
setup
answers

echo "== Caddy's admin API is out of reach of other users"
if curl -s -m 5 -o /dev/null http://127.0.0.1:2019/config/; then echo "It is on a port"; exit 1; fi
if runuser -u nobody -- curl -s -m 5 -o /dev/null --unix-socket /run/rootadmin-caddy/admin.sock http://localhost/config/; then
  echo "Any user can open its socket"; exit 1
fi

echo "== systemd keeps a project off the panel's port"
# The settings the agent gives native projects (agent/internal/native).
bind() {
  systemd-run --quiet --pipe --wait --collect --uid=nobody -p SocketBindAllow=tcp:20001 \
    -p SocketBindDeny=tcp:3333 -p SocketBindDeny=tcp:20000-29999 \
    python3 -c "import socket; s = socket.socket(); s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1); s.bind(('127.0.0.2', $1))"
}
bind 20001
# Ubuntu 22.04 and 24.04 and Debian 12 build systemd without the BPF support
# this rule needs, and ignore it there. SECURITY.md says so.
if systemctl --version | grep -q '+BPF_FRAMEWORK'; then
  if bind 3333 2> /dev/null; then echo "A project could listen on 3333"; exit 1; fi
  if bind 20002 2> /dev/null; then echo "A project could listen on another's port"; exit 1; fi
else
  # shellcheck disable=SC1091
  case "$(. /etc/os-release && echo "$ID:$VERSION_ID")" in
    ubuntu:22.04|ubuntu:24.04|debian:12) echo "NOT enforced: this systemd has no BPF support" ;;
    *) echo "This system should enforce the rule, but its systemd has no BPF support"; exit 1 ;;
  esac
fi

echo "== Installing again keeps the keys"
before=$(sha256sum < /etc/rootadmin/panel.env)
setup
answers
[ "$(sha256sum < /etc/rootadmin/panel.env)" = "$before" ]

echo "== The services come back after a stop"
systemctl stop rootadmin-agent rootadmin-panel rootadmin-caddy
systemctl start rootadmin-caddy rootadmin-panel rootadmin-agent
answers
echo "RootAdmin runs on this system."
