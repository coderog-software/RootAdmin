#!/bin/sh
# RootAdmin one-line installer (M19).
#
#   curl -fsSL https://github.com/coderog-software/RootAdmin/releases/latest/download/install.sh \
#     | sudo sh -s -- --domain panel.example.com
#
# Sets up, on one Debian 12/13 or Ubuntu 22.04/24.04 server:
#   - Docker (the distribution's own docker.io package)
#   - Caddy in a pinned container, serving the panel's domain with automatic HTTPS
#   - the panel container (distroless, read-only, no capabilities) on 127.0.0.1:3333
#   - the agent, enrolled to that panel over loopback
#   - rootadmin-update, which moves to the newest release of your channel
#
# Options:
#   --domain NAME      panel address (required); point its DNS A/AAAA records here first
#   --email ADDRESS    contact for Let's Encrypt (optional)
#   --channel NAME     stable (default) or beta
#   --version X.Y.Z    a specific release instead of the newest in the channel
#
# Safe to run again: existing keys, data and the owner account are kept.
set -eu

REPO="coderog-software/RootAdmin"
# Mirrors (for example without internet access) can override these two.
DOWNLOAD_BASE="${ROOTADMIN_DOWNLOAD_BASE:-https://github.com/$REPO/releases/download}"
IMAGE_REPO="${ROOTADMIN_IMAGE_REPO:-ghcr.io/coderog-software/rootadmin-panel}"
CADDY_IMAGE="caddy:2.11@sha256:ba5419d52b77fc3e52d78418342ed27f009d9d36dbae790d12a5dfbbde1b4ab7"
ETC=/etc/rootadmin
DATA=/var/lib/rootadmin

DOMAIN=""
EMAIL=""
CHANNEL="stable"
VERSION=""

say() { printf '\033[1m==>\033[0m %s\n' "$*"; }
die() { printf 'rootadmin install: %s\n' "$*" >&2; exit 1; }

while [ $# -gt 0 ]; do
  case "$1" in
    --domain) DOMAIN="${2:-}"; shift 2 ;;
    --email) EMAIL="${2:-}"; shift 2 ;;
    --channel) CHANNEL="${2:-}"; shift 2 ;;
    --version) VERSION="${2:-}"; shift 2 ;;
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

case "$DOWNLOAD_BASE" in
  https://*|http://127.0.0.1:*|http://localhost:*) ;;
  *) die "ROOTADMIN_DOWNLOAD_BASE must use https" ;;
esac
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

# ---- Packages -----------------------------------------------------------

say "Installing Docker and tools from $OS_NAME"
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq ca-certificates curl >/dev/null
if ! command -v docker >/dev/null 2>&1; then
  apt-get install -y -qq docker.io >/dev/null
fi
systemctl enable --now docker >/dev/null

# ---- Release ------------------------------------------------------------

latest_version() {
  # Newest release of the channel, from the GitHub API (no jq needed).
  if [ "$CHANNEL" = stable ]; then
    curl -fsSL "https://api.github.com/repos/$REPO/releases/latest"
  else
    curl -fsSL "https://api.github.com/repos/$REPO/releases?per_page=20"
  fi | grep -o '"tag_name": *"v[^"]*"' | head -n 1 | sed 's/.*"v\([^"]*\)"/\1/'
}
[ -n "$VERSION" ] || VERSION=$(latest_version)
[ -n "$VERSION" ] || die "could not find a $CHANNEL release of $REPO"
say "Installing RootAdmin $VERSION ($CHANNEL)"

TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
BASE="$DOWNLOAD_BASE/v$VERSION"
AGENT_FILE="rootadmin-agent_${VERSION}_linux_${ARCH}"
curl -fsSL -o "$TMP/SHA256SUMS" "$BASE/SHA256SUMS"
curl -fsSL -o "$TMP/$AGENT_FILE" "$BASE/$AGENT_FILE"
(cd "$TMP" && grep " $AGENT_FILE\$" SHA256SUMS | sha256sum -c --quiet -) \
  || die "agent checksum does not match SHA256SUMS"
install -m 0755 "$TMP/$AGENT_FILE" /usr/local/bin/rootadmin-agent

IMAGE="$IMAGE_REPO:$VERSION"
docker pull -q "$IMAGE" >/dev/null
docker pull -q "$CADDY_IMAGE" >/dev/null
# The digest from this repository (an image can carry digests of several).
DIGEST=$(docker image inspect --format '{{range .RepoDigests}}{{println .}}{{end}}' "$IMAGE" \
  | grep "^$IMAGE_REPO@sha256:" | head -n 1)
[ -n "$DIGEST" ] || die "could not read the digest of $IMAGE"

# ---- Files --------------------------------------------------------------

install -d -m 0700 "$ETC" "$DATA" "$DATA/backups" "$DATA/caddy" "$DATA/caddy-config"
install -d -m 0700 -o 65532 -g 65532 "$DATA/panel"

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
chmod 0600 "$ETC/panel.env"

cat > "$ETC/release" <<EOF
VERSION=$VERSION
CHANNEL=$CHANNEL
PANEL_IMAGE=$DIGEST
CADDY_IMAGE=$CADDY_IMAGE
EOF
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

# ---- Services -----------------------------------------------------------

cat > /etc/systemd/system/rootadmin-caddy.service <<'EOF'
[Unit]
Description=RootAdmin edge (Caddy)
After=docker.service
Requires=docker.service

[Service]
EnvironmentFile=/etc/rootadmin/release
ExecStartPre=-/usr/bin/docker rm -f rootadmin-caddy
ExecStart=/usr/bin/docker run --rm --name rootadmin-caddy --network host \
  --cap-drop ALL --cap-add NET_BIND_SERVICE --security-opt no-new-privileges \
  -v /var/lib/rootadmin/caddy:/data -v /var/lib/rootadmin/caddy-config:/config \
  -v /etc/rootadmin/caddy-initial.json:/etc/caddy/initial.json:ro \
  ${CADDY_IMAGE} caddy run --resume --config /etc/caddy/initial.json
ExecStop=/usr/bin/docker stop rootadmin-caddy
Restart=always
RestartSec=3

[Install]
WantedBy=multi-user.target
EOF

cat > /etc/systemd/system/rootadmin-panel.service <<'EOF'
[Unit]
Description=RootAdmin panel
After=docker.service
Requires=docker.service

[Service]
EnvironmentFile=/etc/rootadmin/release
ExecStartPre=-/usr/bin/docker rm -f rootadmin-panel
ExecStart=/usr/bin/docker run --rm --name rootadmin-panel \
  --env-file /etc/rootadmin/panel.env -p 127.0.0.1:3333:3333 \
  -v /var/lib/rootadmin/panel:/app/apps/panel/tmp \
  --read-only --tmpfs /tmp --cap-drop ALL --security-opt no-new-privileges \
  ${PANEL_IMAGE}
ExecStop=/usr/bin/docker stop rootadmin-panel
Restart=always
RestartSec=3

[Install]
WantedBy=multi-user.target
EOF

cat > /etc/systemd/system/rootadmin-agent.service <<'EOF'
[Unit]
Description=RootAdmin agent
After=network-online.target docker.service rootadmin-panel.service
Wants=network-online.target

[Service]
ExecStart=/usr/local/bin/rootadmin-agent run --config /etc/rootadmin/agent.json
Restart=always
RestartSec=5

[Install]
WantedBy=multi-user.target
EOF

curl -fsSL -o "$TMP/rootadmin-update" "$BASE/rootadmin-update"
(cd "$TMP" && grep " rootadmin-update\$" SHA256SUMS | sha256sum -c --quiet -) \
  || die "rootadmin-update checksum does not match SHA256SUMS"
install -m 0755 "$TMP/rootadmin-update" /usr/local/sbin/rootadmin-update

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

# ---- Agent --------------------------------------------------------------

if [ ! -f "$DATA/credentials.json" ]; then
  say "Enrolling this server"
  cat > "$ETC/agent.json" <<EOF
{
  "control_plane_url": "http://127.0.0.1:3333",
  "data_dir": "$DATA",
  "edge": {
    "caddy_admin_url": "http://127.0.0.1:2019",
    "local_routes": [{"host": "$DOMAIN", "upstream": "127.0.0.1:3333"}]
  },
  "builds": {"enabled": true}
}
EOF
  chmod 0600 "$ETC/agent.json"
  CODE=$(docker exec rootadmin-panel /nodejs/bin/node ace server:add --name "$(hostname)" | tail -n 1)
  case "$CODE" in rae_*) ;; *) die "could not create an enroll code" ;; esac
  /usr/local/bin/rootadmin-agent enroll --config "$ETC/agent.json" --url http://127.0.0.1:3333 --code "$CODE"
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
echo "  Update later with:  sudo rootadmin-update"
echo "  Settings:           $ETC/panel.env (keep a copy of APP_KEY)"
echo "  Data:               $DATA"
