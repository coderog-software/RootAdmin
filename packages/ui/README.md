# @rootadmin/ui

Vue 3 components that render the **CodeROG Admin Framework** markup (`.cr-` classes).
The framework stays the single source of truth for tokens, theme and components.

- `vendor/coderog.css` — copied verbatim from the framework. Do not edit here.
- `vendor/coderog.js` — kept for reference and icon extraction; **not loaded** in the app,
  because its DOM-mutating behaviours conflict with Vue. Behaviours are reimplemented
  as composables (`useShell`, `useTheme`, `useToast`) and components.
- `src/icons.ts` — generated from `vendor/coderog.js`.
- `src/icons.extra.ts` — RootAdmin icons to upstream into the framework.

Update from the framework:

```bash
npm run sync -w @rootadmin/ui -- "/path/to/CodeROG Admin Framework"
```

Rule: if RootAdmin needs a new element, add it to the framework first (with a demo in its
`index.html`), sync, then wrap it here.
