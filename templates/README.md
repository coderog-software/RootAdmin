# Starter templates

Small starters that the panel's catalogue deploys (Catalogue > Deploy). Each one builds with
RootAdmin's automatic detection, listens on `$PORT`, and has no secrets in it. Deploying one
creates a project that follows this folder of this repository: fork the repository (or copy
the folder into your own) and point the project at it to make it yours.

| Folder | What it is |
| --- | --- |
| `static` | Plain HTML and CSS, served by Caddy |
| `node` | A Node.js HTTP server with no dependencies |
| `node-postgres` | Node.js and PostgreSQL (`DATABASE_URL` from a linked add-on) |
| `nextjs` | A minimal Next.js app (App Router) |
| `vite-react` | React built with Vite, served as static files |
| `php` | A single PHP page, served by FrankenPHP |

Keep them minimal: every dependency here ships to everyone who deploys the template. The
agent's tests check that each folder is detected (`agent/internal/build`).
