# Security policy

RootAdmin controls servers with elevated privileges, so security comes before features.

## Reporting a vulnerability

Please **do not open a public issue**. Use GitHub's private vulnerability reporting
("Security" tab → "Report a vulnerability") on this repository. We aim to acknowledge
reports within 3 working days.

## Baseline controls in this codebase

- Strict Content-Security-Policy with per-request script nonces; framing denied.
- CSRF protection on all state-changing requests; session cookies `HttpOnly`,
  `SameSite=Strict`, `Secure` in production; session id rotated at sign-in.
- No public sign-up: a one-time setup page creates the owner, then closes.
- Rate limiting on sign-in and setup (5 per minute, then a 15-minute block).
- Passwords: 12 to 128 characters, hashed with scrypt.
- CORS disabled; no cross-origin API access by default.
- The server agent only makes outbound connections, refuses group- or world-writable
  config files and non-HTTPS control-plane URLs, and uses only the Go standard library.
- npm install scripts are blocked unless allow-listed (`allowScripts` in `package.json`);
  dependencies are pinned through the lockfile and audited in CI.
