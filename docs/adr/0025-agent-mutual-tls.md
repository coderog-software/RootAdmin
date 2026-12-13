# ADR 0025: Agent mutual TLS with pinned keys, no certificate authority

- Status: proposed (2026-12-13)

## Context
Since M4 agents prove who they are with a bearer credential over HTTPS. A stolen
credential file is enough to impersonate a server, and an agent trusts any panel with a
publicly valid certificate for the panel's name. M15 planned mutual TLS. The usual setup is
a private certificate authority, which means issuing, renewing and revoking certificates,
and usually a library or openssl. Panels also often sit behind a reverse proxy that
terminates TLS, where a client certificate would only reach the app as a header.

## Decision
- **A second listener, only for agents.** With `AGENT_MTLS_PORT` set, the panel starts a
  TLS 1.3 listener that asks every client for a certificate and serves `/agent/v1` only (not
  enroll, nothing else: 404). It runs inside the panel, so certificates are checked on the
  connection itself, never from a header. `AGENT_MTLS_URL` is the address agents dial.
- **Pinned keys instead of a CA.** The panel makes its own ECDSA P-256 key and a
  self-signed certificate on first use (private key encrypted with APP_KEY in settings).
  A ~90-line DER writer in `x509.ts` builds it with `node:crypto`. Each agent makes its own
  key (Go standard library, `client.key` mode 0600) and a self-signed certificate valid for
  365 days. Each side pins the other's public key (sha256 of SPKI).
- **How pins are exchanged.** At enrollment the agent sends its certificate with the
  one-time code over the normal HTTPS address and gets the listener URL and panel pin back.
  Agents enrolled earlier learn the offer from their heartbeat and register a certificate
  with `POST /agent/v1/mtls` using their credential. From then on the panel only accepts
  that server's credential over the listener with the pinned key; a new certificate can
  only be registered over mutual TLS with the current one. Re-enrolling replaces both.
- **Both factors.** The bearer credential is still required over mutual TLS, so a stolen
  credential file without the key, or the key without the credential, is not enough.
- **Renewal.** The agent replaces its certificate 60 days before it expires, over the
  existing mutual TLS connection, and switches only after the panel has pinned the new
  one. The panel refuses client certificates valid for more than 400 days.
- **Requiring it.** `security.agent_mtls.set` (admin, high risk) makes the panel refuse
  token-only agents, except to register a certificate. A refused agent registers by itself.
- The Security page shows which servers use it; each server page shows its connection.

## Consequences
- No new dependencies on either side, and no CA to run.
- One more port to open from servers to the panel. Off until `AGENT_MTLS_PORT` is set.
- Rotating the panel's own key would need every agent to re-pin; there is no tool for that
  yet (the key is valid for 10 years). A lost agent key means enrolling that server again.
