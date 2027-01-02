# ADR 0024: Single sign-on with OpenID Connect, without a library

- Status: proposed (2026-12-13)

## Context
M15 asks for single sign-on so teams can use the identity provider they already run
(Google Workspace, Microsoft Entra ID, Okta, Keycloak, Authentik). OIDC and SAML are the
two standards. Client libraries (openid-client, jose, passport) add dependencies to the
most security-sensitive path in the panel. Node's own `crypto` can verify every signature
OIDC providers use.

## Decision
- **OIDC first, SAML later.** SAML needs XML canonicalisation and XML signature
  verification, which is easy to get wrong without a library. It is deferred until we
  decide whether a dependency is worth it. Most providers that speak SAML also speak OIDC.
- **Authorization code flow with PKCE (S256), state and nonce**, all random per sign-in and
  held in the server-side session for 10 minutes. The client secret goes in the
  `Authorization: Basic` header (client_secret_basic); public clients send no secret.
- **A landing page on the way back.** The session cookie is `SameSite=Strict`, so browsers
  leave it out when the provider sends the person back. `/login/sso/callback` therefore
  answers before the session is read, with a small page that moves on to
  `/login/sso/finish`, where the cookie is sent and the checks above run. This keeps the
  cookie strict everywhere. The callback URL registered at the provider does not change.
- **Hand-written verification with `node:crypto`.** Discovery is checked (issuer must
  match, endpoints must be https) and cached for an hour; signing keys come from the JWKS
  and are re-fetched once when an unknown `kid` appears. ID tokens must be RS/PS/ES
  256/384/512 or EdDSA (never `none` or HMAC); `iss`, `aud`, `azp`, `exp` (2 minutes of
  clock skew), `iat`, `nonce` and `sub` are all checked. Provider calls go through the
  safe HTTP client with timeouts and size limits; http and private addresses are only
  allowed with `MONITOR_ALLOW_PRIVATE`.
- **Linking.** A person is known by `issuer|sub`, stored on `users.sso_subject`. The first
  time, they are matched by email only when the provider marks it verified (or the admin
  chooses to trust emails, needed for Entra ID), and never to an account already linked to
  another identity. Allowed email domains limit who may sign in.
- **Accounts and roles.** Accounts are created on first sign-in only when an admin turns
  that on, with a default role (viewer, member or admin; never owner). A groups claim can
  map provider groups to roles on every sign-in; owners are never changed. Role changes and
  created accounts are in the audit trail.
- **MFA still applies.** A person with two-factor turned on in RootAdmin is asked for it
  after the provider.
- **Requiring SSO keeps a way in.** Only an owner can turn on "require single sign-on".
  Then passwords stop working for everyone except owners, so a broken provider cannot lock
  the team out.
- Configuration is an operation, `sso.oidc.set` (admin, `team:admin`, high risk): it
  checks the provider's discovery document before saving. The client secret is encrypted
  with the app key, hidden in the operation log and never sent back to the browser.

## Consequences
- No new dependencies; about 400 lines of code to review.
- One provider at a time. Several providers, SAML and SCIM provisioning are future work.
- Sign-out does not end the session at the provider (no RP-initiated logout yet).
