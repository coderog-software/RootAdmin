# ADR 0009: Builds run on the server's agent; push webhooks before Git provider apps

- Status: proposed (2026-12-12)

## Context
Module M7 needs to turn a Git push into a Docker image. Options: build on the control
plane and push to a registry, use a hosted builder, or build on the target server.
RootAdmin must stay lightweight and self-hosted, and many installs are one server.

## Decision
- The panel stores projects and build records only. A build is the operation
  `project.build`, which sends a `build.run` job to the agent on the project's server.
- The agent clones with `git` (https only, depth 50, no shell, token passed as an HTTP
  header through `GIT_CONFIG_*` environment variables, never argv or the URL), detects the
  framework, and runs `docker build`. Docker's layer cache is the build cache.
- Detection: a repo `Dockerfile` wins; otherwise a small generated Dockerfile for Next.js,
  Nuxt, Node (`start` script) or static sites (Vite, Astro, CRA, plain `index.html`, served by
  Caddy). Generated builds get a `.dockerignore` so `.git` and `.env` never enter an image.
- Builds are opt-in per agent (`builds.enabled`) and run one at a time per server; other
  jobs keep running alongside them.
- Live logs: the agent batches output and posts it about once a second; the panel keeps
  the last 1 MiB per job and the build page polls for new output. No websockets.
- Job arguments are encrypted at rest with `APP_KEY`, because a build carries the Git token.
- Push webhooks are generic: GitHub and Gitea/Forgejo (HMAC-SHA256 signature) and GitLab
  (secret token header), one random secret per project, compared in constant time.
  Full GitHub/GitLab app integration (repo picker, commit statuses, PR comments) comes with M8.

## Consequences
- No new dependencies in the panel or agent.
- Images live on the server that built them (`rootadmin/<slug>:<build>` and `:<sha>`);
  a shared registry for multi-server deploys is follow-up work.
- Untrusted repository code runs inside `docker build` on the server; only people with
  `projects:write` can create projects, and builds must be enabled on the agent.
