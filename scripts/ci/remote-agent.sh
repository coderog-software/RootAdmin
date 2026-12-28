#!/bin/sh
# Upgrade check: a second agent on this machine that behaves like one on
# another server. Its service cannot see rootadmin-update, so it does not take
# itself for the agent of the panel's own server.
set -eu
install -d -m 0755 /opt/ra-remote
install -d -m 0700 /etc/ra-remote /var/lib/ra-remote
install -m 0755 /usr/local/bin/rootadmin-agent /opt/ra-remote/rootadmin-agent
cat > /etc/ra-remote/agent.json <<JSON
{
  "control_plane_url": "http://127.0.0.1:3333",
  "data_dir": "/var/lib/ra-remote",
  "updates": {"download_base": "$ROOTADMIN_DOWNLOAD_BASE", "release_keys": ["$CHECK_KEY"]}
}
JSON
chmod 0600 /etc/ra-remote/agent.json
code=$(
  cd /opt/rootadmin/current/app/apps/panel
  set -a
  # shellcheck disable=SC1091
  . /etc/rootadmin/panel.defaults
  # shellcheck disable=SC1091
  . /etc/rootadmin/panel.env
  set +a
  runuser -u rootadmin -- /opt/rootadmin/current/node/bin/node ace server:add --name remote-1 | tail -n 1
)
/opt/ra-remote/rootadmin-agent enroll --config /etc/ra-remote/agent.json --url http://127.0.0.1:3333 --code "$code"
cat > /etc/systemd/system/ra-remote.service <<'UNIT'
[Service]
ExecStart=/opt/ra-remote/rootadmin-agent run --config /etc/ra-remote/agent.json
Restart=always
RestartSec=5
TemporaryFileSystem=/usr/local/sbin
UNIT
systemctl daemon-reload
systemctl start ra-remote
