# ADR 0020: Server security scans and managed firewall rules

- Status: proposed (2026-12-13)

## Context
M15 is the security centre: firewall, WAF, rate limits, secrets, vulnerability scanning,
SSH visibility and SSO. It is split into parts. Part 1 covers the server itself: is SSH
set up safely, who is trying to log in, are security updates waiting, and is a firewall
on. Most self-hosted panels either ignore this or run a shell script as root.

## Decision
- **`security.scan` is read-only** and always available: `sshd -T`, `journalctl` for the
  last 24 hours of sshd, `apt-get -s upgrade` (a simulation), `ufw status verbose` and
  `/var/run/reboot-required`. Fixed programs and arguments, no shell. Each section
  reports its own error, so a missing tool hides nothing else.
- **Findings are computed in the panel** (`app/services/security_findings.ts`), not the
  agent, so the rules can change without a new agent. Each says what is wrong and how
  to fix it. Score: 100, minus 30 per critical and 10 per warning.
- **New critical findings raise `security.issue`**, so alert rules and runbooks can react.
- **Firewall management is opt-in on the server** (`"firewall": {"enabled": true}` in
  agent.json), like builds and the edge. The panel asks with `server.firewall.set`
  (admin, high risk). The agent uses ufw (Ubuntu's default) and only changes rules
  commented `rootadmin`. It first allows every SSH port (comment `rootadmin-ssh`, never
  removed), deletes its old rules, adds deny rules before allow rules, sets incoming to
  deny by default and turns ufw on. A rule that would deny SSH from everywhere is refused
  by both panel validation and the agent.
- The agent does not fix SSH settings or install updates in this part: those can break
  access, so the finding tells a person what to run.

## Consequences
- Servers without ufw or apt get partial reports with a clear reason.
- Replacing rules removes and re-adds them, so new connections to managed ports can see
  a gap of a second or so. Established connections are not affected.
- Next parts: rate limits and a WAF at the edge, a secrets vault, image and dependency
  scanning, OIDC/SAML sign-in and mutual TLS for the agent.
