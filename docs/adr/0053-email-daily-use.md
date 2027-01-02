# 0053. Email: webmail, limits and spam

Date: 2026-12-31
Status: Accepted

## Context

ADR 0051 put a mail server on a server. For daily use people need to read mail in a browser,
and the owner needs to know that one stolen password cannot ruin the name of the server's
address with other mail services.

## Decision

- **Bulwark Lite for webmail**, as an unmodified, pinned release. It is a set of static files
  (AGPL-3.0) that talks to the engine from the browser, so no extra program runs on the
  server. It is off by default. Caddy serves it and passes on only the engine's paths for
  sign-in and mail; the engine's admin login is refused from anywhere but this machine.
- **The agent watches, not the panel.** The engine reports deliveries to the agent on
  loopback with a signature. The agent counts receivers per mailbox and hour and pauses the
  mailbox itself, so it also works while the panel is away. It tells the panel until the
  panel has heard it, and the pause stays until an admin ends it.
- **Two signs of a stolen password:** the hourly limit (200 receivers to start with), and at
  least 20 refused receivers that make up a quarter of all. The engine's own limits stay on
  as a second line, but they count messages, not receivers.
- **A pause ends all sessions**, and so does a new password. Otherwise a thief keeps the
  webmail session they opened with the old one.
- **Trusted senders must pass DMARC.** Without that, writing a trusted name on a message would
  get any spam through.
- **Spam is not forwarded.** The receiving service would count it against this server.
- **Forwarding or own rules, not both.** The engine runs one script per mailbox: a rule made in
  webmail would silently end the forwarding an admin set. A forwarded mailbox therefore
  cannot have own rules; the away message still works.
- **Waiting mail shows senders and receivers, never subjects or text.**
- **A project sends with a mailbox of its own**, so it falls under the same limits and can be
  cut off without touching anyone's mail.
- **Native projects cannot listen on the engine's local ports** (2023 to 2026), or one could
  take them while the engine restarts and be sent the agent's login.

## Consequences

- A burst goes a little over the limit before the pause, because reports arrive after the
  fact. In tests a limit of 60 receivers stopped at 60 to 135.
- With webmail on, people can reach the engine's mail API with their own login. It lets them
  share a folder with an address of another customer on the same server. Finding and removing
  such shares is part of phase 3, before customers get access.
- There is no virus scanner: ClamAV needs more than 1 GB of memory. Attachments of risky types
  go to Junk instead.
- A relay service sees all outgoing mail.
