# ADR 0036: Imports from Vercel and Netlify (M18)

- Status: proposed (2026-12-18)

## Context
People moving to RootAdmin have projects on Vercel or Netlify. Recreating each project by
hand (repository, branch, root directory, variables, domains) is slow and easy to get
wrong. The owner asked for the rest of M18 in order: imports first.

## Decision
- **Two operations.** `import.preview` (member, `projects:write`) lists an account's
  projects with repository, branch, root directory, framework, domains and variable
  *names*. `import.run` creates a project here for each chosen one (through the same
  `createProject` as `project.create`, so role, scope and customer limits apply), copies the
  variable values the provider reveals into production and previews, and requests the first
  `project.build` as the same person. Each project is imported on its own; one that fails
  does not stop the others.
- **The token is used once.** It is a sensitive field (encrypted in the operation's stored
  input like every other), sent only to the provider's API, and never written anywhere else.
  The import page keeps it in the browser and sends it with each request; finding projects
  answers JSON so the token never sits in a URL or the session. Errors never repeat it.
- **APIs used** (no SDKs, through `safe_http`): Vercel `GET /v10/projects`,
  `/v9/projects/{id}`, `/v9/projects/{id}/domains`, `/v10/projects/{id}/env` and, because
  the list no longer decrypts, `GET /v1/projects/{id}/env/{envId}` per encrypted variable.
  Netlify `GET /api/v1/sites`, `/api/v1/sites/{id}` and
  `/api/v1/accounts/{account}/env?site_id=`. `IMPORT_VERCEL_API_URL` /
  `IMPORT_NETLIFY_API_URL` point at a proxy or mirror.
- **What maps where.** Vercel targets production/preview map one to one; development-only
  values are left out. Netlify: production = `production` or `all`; previews =
  `deploy-preview`, `branch-deploy` or `all`. Branch-specific values and Vercel system
  variables are listed as skipped. Values the providers keep hidden (Vercel `sensitive`,
  Netlify secrets) are listed as "set by hand". Provider subdomains (`*.vercel.app`,
  `*.netlify.app`) are dropped.
- **Domains are opt-in.** Attaching a domain whose DNS still points at the old host would
  fail certificate issuance, so `domains` defaults to off.

## Consequences
- Serverless functions, edge middleware and `netlify.toml` redirects do not carry over;
  the app is built as a container by the usual detection (noted per project).
- Projects not connected to Git (CLI uploads) cannot be imported.
- cPanel import (files and MySQL from a cPanel account) follows as its own change.
