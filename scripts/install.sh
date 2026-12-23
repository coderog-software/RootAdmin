#!/bin/sh
# RootAdmin one-line installer (M19).
#
#   curl -fsSL https://github.com/coderog-software/RootAdmin/releases/latest/download/install.sh \
#     | sudo sh -s -- --domain panel.example.com
#
# Sets up, natively, on one Debian 12/13 or Ubuntu 22.04/24.04 server:
#   - the panel as a sandboxed systemd service (own user, bundled Node 24) on 127.0.0.1:3333
#   - Caddy (pinned, checksum-checked) serving the panel's domain with automatic HTTPS
#   - the agent, enrolled to that panel over loopback
#   - rootadmin-update, which moves to the newest release of your channel
# Docker is not installed unless you ask for it (--with-docker), and can be
# added later.
#
# Options:
#   --domain NAME      panel address (required); point its DNS A/AAAA records here first
#   --email ADDRESS    contact for Let's Encrypt (optional)
#   --channel NAME     stable (default) or beta
#   --version X.Y.Z    a specific release instead of the newest in the channel
#   --with-docker      also install Docker (the distribution's docker.io) for container apps
#
# Safe to run again: existing keys, data and the owner account are kept.
set -eu

REPO="coderog-software/RootAdmin"
# Mirrors (for example without internet access) can override these.
DOWNLOAD_BASE="${ROOTADMIN_DOWNLOAD_BASE:-https://github.com/$REPO/releases/download}"
CADDY_BASE="${ROOTADMIN_CADDY_BASE:-https://github.com/caddyserver/caddy/releases/download}"
CADDY_VERSION=2.11.9
# sha512 values from Caddy's checksums file for that release.
CADDY_SHA512_amd64=0e85544340290a16ce4bfb76fe7d65e9de1bf3a6e67f5ccfff30b30d27ea4c73e078077b7bf3e58ae60b6b12e44327705287059c775bca5782e8ee85ea7edd75
CADDY_SHA512_arm64=9e5e76d7888542924de2c25353ae87c5f77e2a22c5b1198633cae13688922282e05383d142599205c88d8d80eee5e967d291214d7abce4835329a191b20dd6e0
ETC=/etc/rootadmin
DATA=/var/lib/rootadmin
OPT=/opt/rootadmin

DOMAIN=""
EMAIL=""
CHANNEL="stable"
VERSION=""
WITH_DOCKER=0

say() { printf '\033[1m==>\033[0m %s\n' "$*"; }
die() { printf 'rootadmin install: %s\n' "$*" >&2; exit 1; }

while [ $# -gt 0 ]; do
  case "$1" in
    --domain) DOMAIN="${2:-}"; shift 2 ;;
    --email) EMAIL="${2:-}"; shift 2 ;;
    --channel) CHANNEL="${2:-}"; shift 2 ;;
    --version) VERSION="${2:-}"; shift 2 ;;
    --with-docker) WITH_DOCKER=1; shift ;;
    -h|--help) sed -n '2,22p' "$0" 2>/dev/null || true; exit 0 ;;
    *) die "unknown option $1 (try --help)" ;;
  esac
done

# ---- Checks -------------------------------------------------------------

[ "$(id -u)" = 0 ] || die "run as root (sudo sh -s -- ...)"
[ -n "$DOMAIN" ] || die "--domain is required, e.g. --domain panel.example.com"
DOMAIN=$(printf '%s' "$DOMAIN" | tr '[:upper:]' '[:lower:]')
printf '%s' "$DOMAIN" | grep -Eq '^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$' \
  || die "--domain must be a domain name such as panel.example.com"
if [ -n "$EMAIL" ]; then
  printf '%s' "$EMAIL" | grep -Eq '^[^@[:space:]"\\]+@[^@[:space:]"\\]+\.[^@[:space:]"\\]+$' \
    || die "--email is not an email address"
fi
case "$CHANNEL" in stable|beta) ;; *) die "--channel must be stable or beta" ;; esac
if [ -n "$VERSION" ]; then
  VERSION=${VERSION#v}
  printf '%s' "$VERSION" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+(-beta\.[0-9]+)?$' \
    || die "--version must look like 0.2.0 or 0.2.0-beta.1"
fi
for base in "$DOWNLOAD_BASE" "$CADDY_BASE"; do
  case "$base" in
    https://*|http://127.0.0.1:*|http://localhost:*) ;;
    *) die "download mirrors must use https ($base)" ;;
  esac
done

[ -r /etc/os-release ] || die "cannot read /etc/os-release"
# Read os-release in a subshell: it defines VERSION, which is ours.
# shellcheck disable=SC1091
OS=$(. /etc/os-release && printf '%s:%s' "${ID:-}" "${VERSION_ID:-}")
# shellcheck disable=SC1091
OS_NAME=$(. /etc/os-release && printf '%s' "${PRETTY_NAME:-unknown}")
case "$OS" in
  debian:12|debian:13|ubuntu:22.04|ubuntu:24.04) ;;
  *) die "supported systems: Debian 12/13 and Ubuntu 22.04/24.04 (found $OS_NAME)" ;;
esac
case "$(uname -m)" in
  x86_64|amd64) ARCH=amd64 ;;
  aarch64|arm64) ARCH=arm64 ;;
  *) die "unsupported CPU $(uname -m); amd64 and arm64 are supported" ;;
esac
command -v systemctl >/dev/null 2>&1 || die "systemd is required"

# Caddy needs ports 80 and 443 on every address. Say so before anything is
# installed, unless they are held by the Caddy of an earlier install.
# ROOTADMIN_SKIP_PORT_CHECK=1 leaves the ports to you.
SKIP_PORT_CHECK="${ROOTADMIN_SKIP_PORT_CHECK:-0}"
listeners() { ss -Hltnp "sport = :$1" 2>/dev/null || true; }
if [ "$SKIP_PORT_CHECK" != 1 ] && ! systemctl is-active --quiet rootadmin-caddy; then
  for port in 80 443; do
    held=$(listeners "$port")
    [ -n "$held" ] || continue
    by=$(printf '%s\n' "$held" | sed -n 's/.*users:(("\([^"]*\)".*/\1/p' | sort -u | head -n 1)
    die "port $port is already used by ${by:-another program}. RootAdmin's web server needs ports 80 and 443: stop and disable ${by:-that program} first, or use a fresh server. Nothing was installed."
  done
fi

# ---- Packages -----------------------------------------------------------

export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq ca-certificates curl >/dev/null
if [ "$WITH_DOCKER" = 1 ] && ! command -v docker >/dev/null 2>&1; then
  say "Installing Docker from $OS_NAME"
  apt-get install -y -qq docker.io >/dev/null
  # The Compose plugin, for compose projects (Ubuntu and Debian name it differently).
  apt-get install -y -qq docker-compose-v2 >/dev/null 2>&1 ||
    apt-get install -y -qq docker-compose >/dev/null 2>&1 ||
    say "Docker Compose plugin not installed; compose projects will not build"
fi
if command -v docker >/dev/null 2>&1; then
  systemctl enable --now docker >/dev/null
  WITH_DOCKER=1
fi

# ---- Downloads ----------------------------------------------------------

latest_version() {
  # Newest release of the channel, from the GitHub API (no jq needed).
  if [ "$CHANNEL" = stable ]; then
    curl -fsSL "https://api.github.com/repos/$REPO/releases/latest"
  else
    curl -fsSL "https://api.github.com/repos/$REPO/releases?per_page=50"
  fi | grep -o '"tag_name": *"v[^"]*"' | sed 's/.*"v\([^"]*\)"/\1/' \
    | grep -E '^[0-9]+\.[0-9]+\.[0-9]+(-beta\.[0-9]+)?$' \
    | tr '-' '~' | sort -V | tail -n 1 | tr '~' '-' # the highest; a beta sorts before its release
}
[ -n "$VERSION" ] || VERSION=$(latest_version)
[ -n "$VERSION" ] || die "could not find a $CHANNEL release of $REPO"
say "Installing RootAdmin $VERSION ($CHANNEL) on $OS_NAME"

TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
BASE="$DOWNLOAD_BASE/v$VERSION"
AGENT_FILE="rootadmin-agent_${VERSION}_linux_${ARCH}"
PANEL_FILE="rootadmin-panel_${VERSION}_linux_${ARCH}.tar.gz"
curl -fsSL -o "$TMP/SHA256SUMS" "$BASE/SHA256SUMS"
for f in "$AGENT_FILE" "$PANEL_FILE" rootadmin-update; do
  curl -fsSL -o "$TMP/$f" "$BASE/$f"
  (cd "$TMP" && grep " $f\$" SHA256SUMS | sha256sum -c --quiet -) \
    || die "$f does not match SHA256SUMS"
done

CADDY_FILE="caddy_${CADDY_VERSION}_linux_${ARCH}.tar.gz"
if [ "$ARCH" = amd64 ]; then CADDY_SHA512=$CADDY_SHA512_amd64; else CADDY_SHA512=$CADDY_SHA512_arm64; fi
curl -fsSL -o "$TMP/$CADDY_FILE" "$CADDY_BASE/v$CADDY_VERSION/$CADDY_FILE"
printf '%s  %s\n' "$CADDY_SHA512" "$CADDY_FILE" > "$TMP/caddy.sha512"
(cd "$TMP" && sha512sum -c --quiet caddy.sha512) || die "Caddy download does not match its checksum"

# ---- Files --------------------------------------------------------------

# System users: the panel and Caddy never run as root.
for u in rootadmin rootadmin-caddy; do
  id -u "$u" >/dev/null 2>&1 || useradd --system --home-dir /nonexistent --no-create-home \
    --shell /usr/sbin/nologin "$u"
done

install -d -m 0755 "$OPT" "$OPT/releases" "$OPT/caddy"
# 0751: services may open the files meant for them, but not list the folder.
install -d -m 0751 "$ETC"
install -d -m 0711 "$DATA"
install -d -m 0700 "$DATA/backups" "$DATA/agent"
# Native projects (no Docker): each has its own user under sites/; Caddy may
# pass through to their public files but not list the folders.
install -d -m 0711 "$DATA/sites"
install -d -m 0755 "$OPT/runtimes"
install -d -m 0700 -o rootadmin -g rootadmin "$DATA/panel"
install -d -m 0700 -o rootadmin-caddy -g rootadmin-caddy "$DATA/caddy"

# The panel release: code owned by root and read-only, data outside it.
REL="$OPT/releases/$VERSION"
if [ ! -d "$REL" ]; then
  rm -rf "$REL.new"
  install -d -m 0755 "$REL.new"
  tar -xzf "$TMP/$PANEL_FILE" -C "$REL.new" --no-same-owner
  rm -rf "$REL.new/app/apps/panel/tmp"
  ln -s "$DATA/panel" "$REL.new/app/apps/panel/tmp"
  # Readable by the services, writable by root only, whatever modes the archive had.
  chmod -R u=rwX,go=rX "$REL.new"
  mv "$REL.new" "$REL"
fi
ln -sfn "$REL" "$OPT/current"

tar -xzf "$TMP/$CADDY_FILE" -C "$TMP" caddy
install -m 0755 "$TMP/caddy" "$OPT/caddy/caddy-$CADDY_VERSION"
ln -sfn "$OPT/caddy/caddy-$CADDY_VERSION" "$OPT/caddy/caddy"
install -m 0755 "$TMP/$AGENT_FILE" /usr/local/bin/rootadmin-agent
install -m 0755 "$TMP/rootadmin-update" /usr/local/sbin/rootadmin-update

random() { head -c "$1" /dev/urandom | base64 | tr -d '\n=' | tr '+/' '-_'; }

if [ ! -f "$ETC/panel.env" ]; then
  umask 077
  cat > "$ETC/panel.env" <<EOF
# RootAdmin panel settings. Keep a copy of APP_KEY: secrets and backups need it.
APP_KEY=$(random 32)
APP_URL=https://$DOMAIN
SETUP_TOKEN=$(random 24)
EOF
  umask 022
fi
chown root:rootadmin "$ETC/panel.env"
chmod 0640 "$ETC/panel.env"

# Settings the panel always runs with (also used for one-off ace commands).
cat > "$ETC/panel.defaults" <<'EOF'
NODE_ENV=production
HOST=127.0.0.1
PORT=3333
TZ=UTC
LOG_LEVEL=info
SESSION_DRIVER=cookie
DB_DATABASE=db.sqlite3
LIMITER_STORE=memory
EOF
chmod 0644 "$ETC/panel.defaults"

printf 'VERSION=%s\nCHANNEL=%s\n' "$VERSION" "$CHANNEL" > "$ETC/release"
chmod 0644 "$ETC/release"

TLS_JSON=""
if [ -n "$EMAIL" ]; then
  TLS_JSON=", \"tls\": {\"automation\": {\"policies\": [{\"issuers\": [{\"module\": \"acme\", \"email\": \"$EMAIL\"}]}]}}"
fi
# Caddy's first configuration: the panel's domain in the agent's own server,
# so the agent keeps it (local_routes) when it writes routes later.
cat > "$ETC/caddy-initial.json" <<EOF
{
  "admin": {"listen": "127.0.0.1:2019"},
  "apps": {
    "http": {"servers": {"rootadmin": {"listen": [":443"], "routes": [
      {"@id": "rootadmin:$DOMAIN", "match": [{"host": ["$DOMAIN"]}],
       "handle": [{"handler": "reverse_proxy", "upstreams": [{"dial": "127.0.0.1:3333"}]}],
       "terminal": true}
    ]}}}$TLS_JSON
  }
}
EOF
chown root:rootadmin-caddy "$ETC/caddy-initial.json"
chmod 0640 "$ETC/caddy-initial.json"

# ---- Services -----------------------------------------------------------

cat > /etc/systemd/system/rootadmin-caddy.service <<'EOF'
[Unit]
Description=RootAdmin edge (Caddy)
After=network-online.target
Wants=network-online.target

[Service]
User=rootadmin-caddy
Group=rootadmin-caddy
Environment=XDG_DATA_HOME=/var/lib/rootadmin/caddy XDG_CONFIG_HOME=/var/lib/rootadmin/caddy
ExecStart=/opt/rootadmin/caddy/caddy run --resume --config /etc/rootadmin/caddy-initial.json
AmbientCapabilities=CAP_NET_BIND_SERVICE
CapabilityBoundingSet=CAP_NET_BIND_SERVICE
NoNewPrivileges=yes
ProtectSystem=strict
ProtectHome=yes
PrivateTmp=yes
PrivateDevices=yes
ProtectKernelTunables=yes
ProtectKernelModules=yes
ProtectControlGroups=yes
ReadWritePaths=/var/lib/rootadmin/caddy
LimitNOFILE=1048576
Restart=always
RestartSec=3

[Install]
WantedBy=multi-user.target
EOF

cat > /etc/systemd/system/rootadmin-panel.service <<'EOF'
[Unit]
Description=RootAdmin panel
After=network-online.target
Wants=network-online.target

[Service]
User=rootadmin
Group=rootadmin
WorkingDirectory=/opt/rootadmin/current/app/apps/panel
EnvironmentFile=/etc/rootadmin/panel.defaults
EnvironmentFile=/etc/rootadmin/panel.env
ExecStartPre=/opt/rootadmin/current/node/bin/node ace migration:run --force
ExecStart=/opt/rootadmin/current/node/bin/node bin/server.js
NoNewPrivileges=yes
CapabilityBoundingSet=
ProtectSystem=strict
ProtectHome=yes
PrivateTmp=yes
PrivateDevices=yes
ProtectKernelTunables=yes
ProtectKernelModules=yes
ProtectKernelLogs=yes
ProtectControlGroups=yes
ProtectClock=yes
ProtectHostname=yes
RestrictNamespaces=yes
RestrictRealtime=yes
RestrictSUIDSGID=yes
LockPersonality=yes
RestrictAddressFamilies=AF_INET AF_INET6 AF_UNIX
SystemCallArchitectures=native
ReadWritePaths=/var/lib/rootadmin/panel
UMask=0077
Restart=always
RestartSec=3

[Install]
WantedBy=multi-user.target
EOF

cat > /etc/systemd/system/rootadmin-agent.service <<'EOF'
[Unit]
Description=RootAdmin agent
After=network-online.target rootadmin-panel.service
Wants=network-online.target

[Service]
ExecStart=/usr/local/bin/rootadmin-agent run --config /etc/rootadmin/agent.json
Restart=always
RestartSec=5

[Install]
WantedBy=multi-user.target
EOF

systemctl daemon-reload
systemctl enable --now rootadmin-caddy rootadmin-panel >/dev/null
systemctl restart rootadmin-caddy rootadmin-panel

say "Waiting for the panel"
i=0
until curl -fs -o /dev/null http://127.0.0.1:3333/login; do
  i=$((i + 1))
  [ $i -lt 90 ] || die "the panel did not start; see: journalctl -u rootadmin-panel"
  sleep 2
done
# The panel can only be reached through Caddy. While Caddy fails and restarts
# it looks active for a moment, so it also has to be listening.
caddy_up() {
  systemctl is-active --quiet rootadmin-caddy || return 1
  ! command -v ss >/dev/null 2>&1 || [ -n "$(listeners 443)" ]
}
i=0
until [ "$SKIP_PORT_CHECK" = 1 ] || caddy_up; do
  i=$((i + 1))
  [ $i -lt 15 ] || die "the web server (Caddy) did not start, so the panel cannot be reached; see: journalctl -u rootadmin-caddy. Run this again once it is fixed."
  sleep 2
done

# ---- Agent --------------------------------------------------------------

panel_ace() {
  # One-off ace command as the panel user, with the panel's settings.
  (
    cd "$OPT/current/app/apps/panel"
    set -a
    # shellcheck disable=SC1091
    . "$ETC/panel.defaults"
    # shellcheck disable=SC1091
    . "$ETC/panel.env"
    set +a
    runuser -u rootadmin -- "$OPT/current/node/bin/node" ace "$@"
  )
}

BUILDS=false
[ "$WITH_DOCKER" = 1 ] && BUILDS=true
if [ ! -f "$DATA/agent/credentials.json" ]; then
  say "Enrolling this server"
  cat > "$ETC/agent.json" <<EOF
{
  "control_plane_url": "http://127.0.0.1:3333",
  "data_dir": "$DATA/agent",
  "edge": {
    "caddy_admin_url": "http://127.0.0.1:2019",
    "local_routes": [{"host": "$DOMAIN", "upstream": "127.0.0.1:3333"}]
  },
  "builds": {"enabled": $BUILDS},
  "docker": {"manage": true},
  "native": {"enabled": true}
}
EOF
  chmod 0600 "$ETC/agent.json"
  CODE=$(panel_ace server:add --name "$(hostname)" | tail -n 1)
  case "$CODE" in rae_*) ;; *) die "could not create an enroll code" ;; esac
  /usr/local/bin/rootadmin-agent enroll --config "$ETC/agent.json" --url http://127.0.0.1:3333 --code "$CODE"
fi
if [ -f "$ETC/agent.json" ] && ! grep -q '"native"' "$ETC/agent.json"; then
  # Older installs: turn on native projects (static sites, Node apps).
  sed -i '$ s/^}$/  ,"native": {"enabled": true}\n}/' "$ETC/agent.json"
fi
if [ "$WITH_DOCKER" = 1 ] && [ -f "$ETC/agent.json" ]; then
  # The agent may have rewritten the file over several lines.
  sed -i '/"builds"/,/}/ s/"enabled": *false/"enabled": true/' "$ETC/agent.json"
fi
systemctl enable --now rootadmin-agent >/dev/null
systemctl restart rootadmin-agent

# ---- Done ---------------------------------------------------------------

TOKEN=$(sed -n 's/^SETUP_TOKEN=//p' "$ETC/panel.env")
umask 077
printf 'https://%s/setup?token=%s\n' "$DOMAIN" "$TOKEN" > "$ETC/setup-link"
say "RootAdmin $VERSION is running."
echo
echo "  Create the owner account (this link works once, until the owner exists):"
echo "    $(cat "$ETC/setup-link")"
echo
if [ "$WITH_DOCKER" = 1 ]; then
  echo "  Docker:             on (container apps, databases and builds available)"
else
  echo "  Docker:             off (lighter): static sites and Node apps run natively."
  echo "                      Add Docker later from the server's page in the panel,"
  echo "                      or run this again with --with-docker"
fi
echo "  Update later with:  sudo rootadmin-update"
echo "  Settings:           $ETC/panel.env (keep a copy of APP_KEY)"
echo "  Data:               $DATA"
