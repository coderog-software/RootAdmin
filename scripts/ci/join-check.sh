#!/bin/sh
# Join check: a server is added to a panel with install.sh --join. Run as root
# on a throwaway machine from the repository root:
#   join-check.sh VERSION WWW
# WWW holds v<VERSION>/ as published. The panel is unpacked and started by hand
# as an ordinary process, so for the installer this is a server without one.
set -eu
VERSION=$1
WWW=$(cd "$2" && pwd)
PANEL=http://127.0.0.1:3333
T=$(mktemp -d)
ROOTADMIN_RELEASE_KEYS=$(sh scripts/ci/sign-for-checks.sh "$T/key.pem" "$WWW/v$VERSION")
export ROOTADMIN_RELEASE_KEYS
chmod 0755 "$T"
tar -xzf "$WWW/v$VERSION/rootadmin-panel_${VERSION}_linux_amd64.tar.gz" -C "$T"
mkdir -p "$T/app/apps/panel/tmp"

ace() {
  (
    cd "$T/app/apps/panel"
    env NODE_ENV=production HOST=127.0.0.1 PORT=3333 TZ=UTC LOG_LEVEL=info SESSION_DRIVER=cookie \
      DB_DATABASE=db.sqlite3 LIMITER_STORE=memory APP_KEY=only-for-this-check-0123456789abcdef \
      APP_URL="$PANEL" "$T/node/bin/node" "$@"
  )
}
ace ace migration:run --force > /dev/null
ace bin/server.js > "$T/panel.log" 2>&1 &
(cd "$WWW" && exec python3 -m http.server 8000 --bind 127.0.0.1 > /dev/null 2>&1) &
i=0
until curl -fs -o /dev/null "$PANEL/login"; do
  i=$((i + 1))
  [ $i -lt 60 ] || { cat "$T/panel.log"; exit 1; }
  sleep 1
done

join() {
  env ROOTADMIN_DOWNLOAD_BASE=http://127.0.0.1:8000 \
    ROOTADMIN_SKIP_PORT_CHECK="$(sh scripts/ci/free-443.sh held)" \
    sh "$WWW/v$VERSION/install.sh" --version "$VERSION" --join "$PANEL" "$@"
}
code() { ace ace server:add --name "$1" | tail -n 1; }
# What the panel knows about a server, once its agent has reported.
reported() {
  i=0
  until ace -e '
    const { DatabaseSync } = require("node:sqlite")
    const s = new DatabaseSync("tmp/db.sqlite3", { readOnly: true })
      .prepare("select * from servers where name = ?").get(process.argv[1])
    const f = JSON.parse(s?.facts ?? "{}")
    if (!s?.metrics || s.agent_version !== "v" + process.argv[2]) process.exit(1)
    console.log(s.name, s.agent_version, "native:", f.native === true, "docker install:", f.dockerInstall === true)
  ' "$1" "$VERSION" 2> /dev/null; do
    i=$((i + 1))
    [ $i -lt 90 ] || { echo "$1 did not report"; exit 1; }
    sleep 1
  done
}

echo "== A wrong code leaves no half-connected agent"
if join --agent-only --code rae_wrong; then echo "It joined anyway"; exit 1; fi
[ ! -e /etc/rootadmin/agent.json ]

echo "== Agent only"
join --agent-only --code "$(code watched)"
reported watched | tee "$T/out"
grep -q 'native: false' "$T/out"
[ ! -e /etc/systemd/system/rootadmin-caddy.service ]
[ "$(stat -c %a /etc/rootadmin/agent.json)" = 600 ]

echo "== The same server again, with a new code, keeps its settings"
sed -i 's/^{$/{ "allowed_services": ["nginx"],/' /etc/rootadmin/agent.json
join --code "$(code again)"
reported again
grep -q nginx /etc/rootadmin/agent.json

echo "== A server that hosts sites"
systemctl disable --now rootadmin-agent
rm -rf /etc/rootadmin /var/lib/rootadmin /etc/systemd/system/rootadmin-agent.service
used=$(code hosting)
join --code "$used"
reported hosting | tee "$T/out"
grep -q 'native: true' "$T/out"
systemctl is-active rootadmin-agent rootadmin-caddy
[ ! -e /etc/rootadmin/release ] && [ ! -e /etc/rootadmin/panel.env ] && [ ! -e /usr/local/sbin/rootadmin-update ]

echo "== A used code changes nothing"
if join --code "$used"; then echo "It joined anyway"; exit 1; fi
systemctl is-active rootadmin-agent
echo "Joining works."
