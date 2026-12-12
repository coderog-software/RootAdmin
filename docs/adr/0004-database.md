# ADR 0004: SQLite by default, PostgreSQL for larger installs

- Status: proposed (2026-12-12)

## Decision
A single-node install uses SQLite (no extra service, lowest footprint). PostgreSQL is
supported for multi-node or larger installs (module M16). Code must stay portable across both.
