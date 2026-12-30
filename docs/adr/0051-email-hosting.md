# 0051. Email hosting with Stalwart

Date: 2026-12-30
Status: Accepted

## Context

RootAdmin hosts sites but not the mail of their domains, which people moving from other
panels expect. It has to stay light and secure, run without Docker, and hold the mail of
customers who must not see each other.

## Decision

- **Stalwart, as one unmodified binary.** It does SMTP, IMAP, POP3, DKIM, SPF, DMARC and spam
  filtering in one process of about 150 MB, where Postfix, Dovecot and Rspamd are three
  programs with their own settings. It is AGPL-3.0: we download the official release with a
  pinned sha256, run it as a separate program and use only the free edition.
- **Off by default, per server**, and allowed by the server's own `agent.json`.
- **The panel's database says what should exist.** The agent brings one domain at a time in
  line through the engine's API and writes only differences. Mail is never deleted because
  something is missing from a request, only when its id is named.
- **Mailboxes are matched by the panel's id**, kept in the engine's `externalId`. A deleted
  mailbox is renamed to an address nobody knows and signed out, which frees its address and
  keeps the mail for 14 days.
- **A domain is off until its MX record points here.** Otherwise adding someone else's domain
  would keep the mail that others on the server send to it. An admin can turn it on by hand.
- **Passwords become a scrypt hash when the request comes in**, before it is stored
  (`prepare` in the operation registry). The salt is a keyed hash of address and password, so
  a repeated request with an `Idempotency-Key` is still the same request.
- **Only mail ports are public.** The engine's web API, JMAP and calendars stay on loopback,
  its own web interface is off, and hosted mailboxes get a role without free/busy lookups and
  sharing rights, which the trial showed to leak between customers. VRFY and EXPN are off.
- **Caddy gets the certificate** for the mail server's name, and the agent copies it to the
  engine when it changes, without a restart.
- **One DKIM key per domain, RSA 2048, without rotation.** The engine's own rotation changes
  DNS records that people add by hand.
- **Turning off a mailbox stops sign-in and sending, not receiving.** The engine would accept
  the mail and bounce it later, to senders that are often forged.

## Consequences

- Mail is not in RootAdmin's backups yet, and there is no webmail, no forwarding to other
  servers and no access for hosting customers. These are the next phases.
- Every update of the engine is a change to the pinned version and checksums in the agent.
  The agent goes back to the old binary when the new one does not start; there is no copy of
  the data from before.
- Signed-in people can tell whether an address on the server exists by sending to it, as on
  most mail servers.
- Programs on the server can reach the engine's API on loopback, but need a login: a mailbox
  owner who can also run code there could share folders over JMAP with other customers.
