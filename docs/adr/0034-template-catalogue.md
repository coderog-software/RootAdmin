# ADR 0034: Template catalogue (M18 part 1)

- Status: proposed (2026-12-18)

## Context
New users should get a working site in one step, like Vercel's templates, without learning
how projects, add-ons and variables fit together. The owner chose the catalogue as the first
part of M18, in two parts: starters from git first, then apps from images with data volumes.

## Decision
- **The catalogue is built into the panel** (`app/catalogue/templates.ts`). Nothing is fetched
  from a remote index, so what can be deployed changes only with a RootAdmin release and can
  be reviewed in the code. `CATALOGUE_REPO_URL` / `CATALOGUE_BRANCH` point at a fork or mirror.
- **Starters live in this repository** (`templates/`): static, Node.js, Node.js + PostgreSQL,
  Next.js, React (Vite) and PHP. They are minimal, listen on `$PORT`, carry no secrets, and
  ship lockfiles so dependency scanning (M15) sees exact versions. The agent's tests check that
  every folder is detected, so a starter cannot drift from the build system. Laravel points at
  Laravel's official skeleton (`laravel/laravel`, branch `13.x`). Third-party starters that
  are not maintained (old Next.js majors with known advisories) were left out on purpose.
- **`template.deploy`** (member, `projects:write`; plus `databases:write` for tokens when the
  template has add-ons, as `addon.create` needs) creates the project, its add-ons and links,
  and its variables in production and previews, then requests `project.build` as the same
  person, which deploys to production. Generated values (e.g. Laravel's `APP_KEY`) are fresh
  per project and stored encrypted like any variable. `catalogue.list` lists templates.
  Creating projects and add-ons moved into `services/project_setup.ts`, so the catalogue and
  `project.create` / `addon.create` apply the same checks (customer limits included).
- **`${link:NAME}`** in a variable copies a linked add-on's variable at each deploy, e.g.
  Laravel's `DB_URL` from `DATABASE_URL`, so it follows the add-on. An unknown name fails the
  deploy instead of starting with an empty value.
- Customers and resellers don't see the catalogue yet (the default-deny gate keeps it staff
  only). No new dependencies in the panel.

## Consequences
- A deployed starter follows this repository's folder; to change the code, people fork it and
  point the project at their copy. A "copy to my GitHub" step can come with the GitHub App.
- Part 2: apps (WordPress, Ghost, ...) from pinned images with data volumes, through an
  agent allow-list like add-ons'.
