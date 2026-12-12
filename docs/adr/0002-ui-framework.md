# ADR 0002: CodeROG Admin Framework is the only UI library

- Status: accepted (2026-12-12)

## Decision
All screens use the CodeROG Admin Framework (`coderog.css`, `.cr-` classes). `@rootadmin/ui`
wraps its markup as Vue components. `coderog.js` is not loaded in the app; its behaviours are
re-implemented as Vue composables because its DOM mutations conflict with Vue.

## Consequences
New elements are added to the framework first, then synced (`npm run sync -w @rootadmin/ui`).
No Tailwind or second component library.
