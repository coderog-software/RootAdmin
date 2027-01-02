---
title: Security
description: Scan servers, manage the firewall, protect domains at the edge, keep secrets in a vault, scan for vulnerabilities, and turn on SSO, 2FA and agent mutual TLS.
group: Guides
order: 40
---

RootAdmin's baseline is on from the first minute: strict CSP, CSRF protection, `SameSite=Strict` cookies, no public sign-up, rate-limited sign-in, scrypt password hashing, scoped and expiring tokens, and a hash-chained audit trail. The **Security** page helps with the rest.

## Server scans

**Scan now** asks the server's agent, read-only, for its SSH settings and recent logins, waiting package updates and firewall state. RootAdmin scores the server and lists findings with a fix for each, for example *Root can log in over SSH with a password*. New critical findings raise the `security.issue` alert.

## Firewall

With `"firewall": {"enabled": true}` in the server's `agent.json`, admins can manage **ufw** rules from the Security page: port, protocol, source (any, an IP or a CIDR) and allow or deny. **Allow web (80, 443)** adds the usual rules. Applying replaces only the rules RootAdmin manages, keeps rules you added by hand, and **always keeps SSH open**, so you cannot lock yourself out.

## Edge protection

For each domain, admins can add, in Caddy:

- allow and deny lists of addresses (403),
- blocked paths, such as `/wp-login.php` (404),
- a request body limit (413),
- security headers,
- a per-address **rate limit** in requests a minute that bans an address (429) for the minutes you choose.

The server's page lists the addresses banned right now.

## Secrets vault

Keep API keys and passwords in **Secrets**, not in variables. They are write-only, versioned, filled in at deploy time and masked in logs. See [Environment variables and secrets](/docs/environment-and-secrets/#the-secrets-vault).

## Vulnerability scanning

RootAdmin can check the packages in every build against the [OSV](https://osv.dev) database: app packages from lockfiles, and OS packages from the image (Debian, Ubuntu and Alpine), without running the image. A project's page then shows **Known vulnerabilities** by severity.

Automatic checks are **off by default**, because package names and versions are sent to a third party. An admin turns them on (after every build, plus a daily recheck of live builds). You can also run a check by hand, or point `OSV_API_URL` at a mirror.

## Two-factor sign-in

Everyone can turn on authenticator-app 2FA under **Settings → Security**. Codes cannot be replayed; recovery codes are hashed and single-use.

## Single sign-on (OIDC)

Admins set up sign-in with any OpenID Connect provider (Google Workspace, Microsoft Entra ID, Okta, Authentik, Keycloak and others) under **Settings → Single sign-on**:

1. Register the redirect URI `https://panel.example.com/login/sso/callback` at the provider.
2. Enter the issuer, client id and secret. RootAdmin checks the provider's discovery document before saving.
3. Optionally restrict sign-in to email domains, create accounts automatically with a default role, and map groups to roles (never to owner).

2FA still applies after SSO. Only an owner can **require** SSO, which stops passwords for everyone except owners (the break-glass path).

## Agent mutual TLS

Set `AGENT_MTLS_PORT` on the panel to open a TLS 1.3 listener for agents. Each agent makes its own key and certificate; the panel pins it, and the agent pins the panel's, with no certificate authority involved. Certificates renew automatically 60 days before they expire. An admin can then **require** mutual TLS, so the panel refuses agents that are not on it.

## Reporting a vulnerability

Please report security problems privately. See the [security policy](/security/).
