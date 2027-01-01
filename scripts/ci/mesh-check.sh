#!/bin/sh
# Mesh check: two servers join the WireGuard mesh, one runs the image registry,
# a project runs on both, and all of it comes back after a restart (ADR 0027).
# Each server is a container that boots systemd and has its own network and
# Docker; the kernel needs WireGuard. Run as root from the repository root:
#   mesh-check.sh VERSION WWW
# WWW holds v<VERSION>/ as published.
set -eu
VERSION=$1
WWW=$2
ONE=172.30.88.11
TWO=172.30.88.12
NODE=/opt/rootadmin/current/node/bin/node
ROOTADMIN_RELEASE_KEYS=$(sh scripts/ci/sign-for-checks.sh "$(mktemp -d)/key.pem" "$WWW/v$VERSION")
modprobe wireguard

docker build -q -t mesh-server - <<'EOF'
FROM debian:13
RUN apt-get update -qq && apt-get install -y -qq systemd systemd-sysv dbus iproute2 iputils-ping openssl \
  python3 git curl ca-certificates docker.io wireguard-tools
CMD ["/sbin/init"]
EOF
docker network create --subnet 172.30.88.0/24 mesh-check > /dev/null

on() { # server, command...
  server=$1
  shift
  docker exec -e ROOTADMIN_RELEASE_KEYS="$ROOTADMIN_RELEASE_KEYS" \
    -e ROOTADMIN_DOWNLOAD_BASE=http://127.0.0.1:8000 "$server" "$@"
}
wait_for() { # seconds, what, command...
  n=$1 what=$2
  shift 2
  until "$@" > /dev/null 2>&1; do
    n=$((n - 1))
    [ "$n" -gt 0 ] || { echo "Timed out: $what"; exit 1; }
    sleep 1
  done
}
booted() { on "$1" systemctl is-system-running | grep -qE 'running|degraded'; }
start() { # name, address
  docker run -d --name "$1" --hostname "$1" --network mesh-check --ip "$2" --privileged --cgroupns=private \
    --tmpfs /run --tmpfs /run/lock -v /var/lib/docker -v "$PWD:/repo:ro" -w /repo \
    --add-host "panel.internal:$ONE" --add-host git.internal:127.0.0.1 mesh-server > /dev/null
  wait_for 60 "$1 to boot" booted "$1"
  docker exec -d "$1" python3 -m http.server 8000 --bind 127.0.0.1 --directory "$WWW"
}
use_fleet() { # as the owner of a server allows it
  on "$1" sed -i 's/^{$/{ "fleet": {"enabled": true},/' /etc/rootadmin/agent.json
  on "$1" systemctl restart rootadmin-agent
}
site() { on one curl -fsk -m 5 --resolve web.internal:443:127.0.0.1 https://web.internal/ | grep -q 'on two servers'; }
copies() { on "$1" docker ps --quiet --filter label=rootadmin.project --filter status=running | grep -c .; }

echo "== The panel's server"
start one "$ONE"
on one sh "$WWW/v$VERSION/install.sh" --domain panel.internal --version "$VERSION" --with-docker
use_fleet one
wait_for 60 "the panel through Caddy" on one curl -fsk -o /dev/null https://panel.internal/login
# A Git server on it, with a certificate it trusts.
on one sh -eu -c '
  mkdir -p /srv/git/cgi-bin /tmp/web
  echo "<h1>I run on two servers</h1>" > /tmp/web/index.html
  cd /tmp/web
  git init -q -b main . && git add . && git -c user.name=Check -c user.email=check@example.com commit -q -m Site
  git clone -q --bare . /srv/git/web.git
  chown -R nobody /srv/git/web.git
  printf "%s\n" "#!/bin/sh" "GIT_PROJECT_ROOT=/srv/git GIT_HTTP_EXPORT_ALL=1 exec git http-backend" > /srv/git/cgi-bin/git
  chmod 755 /srv/git/cgi-bin/git
  openssl req -x509 -newkey rsa:2048 -nodes -days 2 -subj /CN=git.internal -addext subjectAltName=DNS:git.internal \
    -keyout /srv/git.key -out /usr/local/share/ca-certificates/git.crt 2> /dev/null
  update-ca-certificates > /dev/null
  cat > /etc/systemd/system/git-server.service <<EOF
[Service]
WorkingDirectory=/srv/git
ExecStart=/usr/bin/python3 -c "import http.server as h, ssl; s = h.ThreadingHTTPServer((\"127.0.0.1\", 8443), h.CGIHTTPRequestHandler); c = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER); c.load_cert_chain(\"/usr/local/share/ca-certificates/git.crt\", \"/srv/git.key\"); s.socket = c.wrap_socket(s.socket, server_side=True); s.serve_forever()"
[Install]
WantedBy=multi-user.target
EOF
  systemctl enable -q --now git-server
'
wait_for 20 "the Git server" on one git ls-remote https://git.internal:8443/cgi-bin/git/web.git

echo "== The other server joins the panel"
start two "$TWO"
root=$(on one find /var/lib/rootadmin/caddy -name root.crt)
on one cat "$root" | docker exec -i two sh -c 'cat > /usr/local/share/ca-certificates/panel.crt && update-ca-certificates > /dev/null'
code=$(on one sh -c "
  cd /opt/rootadmin/current/app/apps/panel
  set -a; . /etc/rootadmin/panel.defaults; . /etc/rootadmin/panel.env; set +a
  runuser -u rootadmin -- $NODE ace server:add --name two" | tail -n 1)
on two sh "$WWW/v$VERSION/install.sh" --version "$VERSION" --with-docker --join https://panel.internal --code "$code"
use_fleet two

on one "$NODE" scripts/ci/mesh-check.mjs set-up "$ONE:51888"

echo "== The registry answers only on the mesh, and only with a certificate"
on one sh -c 'ss -Hltn "sport = :5443"'
[ "$(on one sh -c 'ss -Hltn "sport = :5443"' | awk '{print $4}')" = 10.88.0.1:5443 ]
certs=/etc/docker/certs.d/10.88.0.1:5443
on two curl -fsS -o /dev/null --cacert "$certs/ca.crt" --cert "$certs/client.cert" --key "$certs/client.key" https://10.88.0.1:5443/v2/
if on two curl -fsS -o /dev/null --cacert "$certs/ca.crt" https://10.88.0.1:5443/v2/; then
  echo "It answered without a certificate"; exit 1
fi

echo "== The site answers from either server"
wait_for 30 "the site" site
[ "$(copies one)" = 1 ]
[ "$(copies two)" = 1 ]
mine=$(on one docker ps --quiet --filter label=rootadmin.project)
on one docker stop "$mine" > /dev/null
wait_for 30 "the site from the other server's copy" site
on one docker start "$mine" > /dev/null

for server in two one; do
  echo "== $server restarts"
  docker restart "$server" > /dev/null
  wait_for 60 "$server to boot" booted "$server"
  wait_for 120 "the copy on $server" copies "$server"
  wait_for 60 "the mesh" on "$server" ping -c 1 -W 1 "$([ "$server" = one ] && echo 10.88.0.2 || echo 10.88.0.1)"
done
wait_for 60 "the registry" on two curl -fsS -o /dev/null --cacert "$certs/ca.crt" --cert "$certs/client.cert" \
  --key "$certs/client.key" https://10.88.0.1:5443/v2/
mine=$(on one docker ps --quiet --filter label=rootadmin.project)
on one docker stop "$mine" > /dev/null
wait_for 60 "the site from the other server's copy after the restarts" site
on one docker start "$mine" > /dev/null
on one "$NODE" scripts/ci/mesh-check.mjs after-restart
wait_for 30 "the site" site
echo "The mesh, the registry and a project on two servers work, also after a restart."
