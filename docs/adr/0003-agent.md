# ADR 0003: Go agent, outbound only, standard library only

- Status: accepted (2026-12-12)

## Decision
`rootadmin-agent` is a static Go binary. It dials out to the control plane (HTTPS with a per-server bearer credential since M4; mutual TLS is planned with the M15 security centre) and
never listens on a port. It uses only the Go standard library unless an ADR approves a module.

## Why
Servers behind NAT work, no privileged port is exposed, and the supply chain stays small
(the M0 binary is about 2 MB).
