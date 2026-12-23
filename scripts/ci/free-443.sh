#!/bin/sh
# Some GitHub runners have a service of their own on 127.0.0.2:443, and Caddy
# cannot take :443 on every address next to it. On those, and only those, this
# CI machine's Caddy listens on 127.0.0.1 instead. Run as root after install.sh,
# which needs ROOTADMIN_SKIP_PORT_CHECK=1 there: "free-443.sh held" says so.
set -eu
CONFIG=/etc/rootadmin/caddy-initial.json
held() { ss -Hltn 'sport = :443' | grep -q '127\.0\.0\.2:443'; }
if [ "${1:-}" = held ]; then
  if held; then echo 1; else echo 0; fi
  exit 0
fi
held || exit 0
echo "The runner holds 127.0.0.2:443; Caddy listens on 127.0.0.1 in this check"
systemctl stop rootadmin-caddy
sed -i 's/"listen": \[":443"\]/"listen": ["127.0.0.1:443"]/' "$CONFIG"
grep -q '"127\.0\.0\.1:443"' "$CONFIG"
rm -f /var/lib/rootadmin/caddy/caddy/autosave.json
systemctl reset-failed rootadmin-caddy
systemctl start rootadmin-caddy
