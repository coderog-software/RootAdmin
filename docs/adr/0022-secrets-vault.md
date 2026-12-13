# ADR 0022: A write-only secrets vault in the panel

- Status: proposed (2026-12-13)

## Context
M15 asks for a secrets vault. Projects already store environment variables encrypted
with APP_KEY (M8), but the same API key is often copied into many projects, rotation
means editing each one, and nothing says where a value is used. External vaults
(HashiCorp Vault, Infisical, cloud secret managers) are large services to run next to a
panel that should stay small.

## Decision
- **Secrets live in the panel database** (`secrets`), shared with every project or
  belonging to one. A project's own secret wins over a shared one of the same name.
- **Sealed with AES-256-GCM under a vault key**: `VAULT_KEY` (32 random bytes) when
  set, otherwise a key derived from APP_KEY with HKDF, so a fresh install needs no
  setup. Each value is bound to its secret id and version as GCM additional data, so a
  sealed value cannot be moved to another row or put back as an older version. Each
  value records a short id of the key that sealed it, so a wrong key fails clearly.
- **Write-only.** `secret.set` and `secret.remove` are admin-only, high risk and need
  the new `secrets:write` scope. No page, API, MCP tool, copilot tool or operation
  returns a value; `secret.list` returns names, versions, dates and usage only. The
  value field is a sensitive operation field, so the operation log stores it encrypted
  and shows it as hidden.
- **Used by reference.** An environment variable value may contain
  `${secret:NAME}`, also inside a longer value (`postgres://app:${secret:DB_PASS}@db`).
  The reference is checked when the variable is set and filled in only when a deploy
  builds the container's environment (which travels to the agent in the job's encrypted
  arguments, as before). A missing secret stops the deploy with a clear error instead of
  starting it with an empty value. Replacing a secret makes a new version; running
  deployments keep the old value until they deploy again.
- **Masked in logs.** Runtime logs shown in the panel are masked with the secrets that
  project can see, and job logs given to the copilot are masked with every secret,
  so a value an app prints does not reach the browser or an AI provider. Values under
  6 characters are not masked (they would hide ordinary words).
- **Removal is guarded.** Removing a secret still referenced is refused unless forced.

## Consequences
- No new service or dependency; the vault is a table and Node's `crypto`.
- The vault key must be kept with backups: a restored panel database cannot open its
  secrets without the same VAULT_KEY (or APP_KEY when VAULT_KEY is not set).
- Rotating the vault key itself (re-sealing every secret) is not built yet.
- Values are only as safe as the panel host and the containers that receive them; the
  vault removes copies and adds an audit trail, it does not hide values from the app
  that uses them.
- Later: per-secret access lists, expiry reminders, and pulling values from an outside
  vault.
