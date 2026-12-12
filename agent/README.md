# rootadmin-agent

A single static Go binary that runs on each managed server.

- **Outbound only.** It dials the control plane; it never listens on a port.
- **Standard library only.** No third-party Go modules, so the supply chain stays small.
- **Refuses unsafe config.** Config files writable by other users, unknown fields, or
  non-HTTPS control-plane URLs are rejected.

Status: M0 skeleton. Enrollment, mTLS, heartbeats and typed operations come in module M4.

```bash
go test ./...
go build -trimpath -ldflags="-s -w -X main.version=v0.1.0" -o rootadmin-agent ./cmd/rootadmin-agent
```
