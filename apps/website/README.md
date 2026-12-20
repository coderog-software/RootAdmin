# rootadmin.io website

The marketing site and documentation for RootAdmin, published at <https://rootadmin.io>.
Plain static HTML built by one Node.js script with **no dependencies**, styled with the
CodeROG Admin Framework tokens (`packages/ui/vendor/coderog.css`) plus `assets/site.css`.

```sh
npm run website:build     # node apps/website/build.mjs  -> apps/website/dist
npm run website:check     # every internal link, image and anchor resolves; no inline JS/CSS
python3 -m http.server 8080 --directory apps/website/dist
```

`build.mjs` options: `--offline` (no GitHub API call), `--releases file.json` (release data
in the GitHub API shape), `--source DIR` (repository checkout to take docs from),
`--ref TAG` (for "view source" links). `GITHUB_TOKEN` raises the API rate limit.

## Where content comes from

| Page | Source |
| --- | --- |
| Home, features, solutions, "moving from", roadmap | `src/pages.mjs`, `content/features.mjs`, `content/pages.mjs` |
| Getting started and guides (`/docs/<slug>/`) | `content/docs/*.md` (front matter: `title`, `description`, `group`, `order`, `nav`) |
| Reference (`/docs/reference/...`, `/docs/api/`) | `docs/install.md`, `docs/api.md`, `agent/README.md`, `packages/plugin-sdk/README.md`, `terraform-provider/README.md`, `plugins/whmcs/README.md` |
| Architecture (`/docs/architecture/`) | `docs/adr/*.md` |
| Security | `SECURITY.md` |
| Changelog, install command, downloads, version badges | GitHub releases API at build time |
| Blog | `content/blog/YYYY-MM-DD-slug.md` (front matter: `title`, `date`, `description`) |
| `/install.sh` | `scripts/install.sh` of the newest release |
| `/llms.txt`, `/llms-full.txt`, `/search.json`, `sitemap.xml`, RSS | Generated |

Screenshots are WebP files in `assets/screens/` (at most 1600 px wide).

## Deploying

`.github/workflows/website.yml` builds and deploys to GitHub Pages:

- after every successful **Release** run for a tag, so a new release updates the version,
  install command, downloads, changelog and docs on its own;
- on pushes to `main` that change the site;
- by hand (*Actions → Website → Run workflow*).

Docs and `install.sh` are taken from the newest release tag (stable if any, else beta), so
the site documents what people install. Pull requests that touch the site or the docs get a
build and link check.

One-time setup: *Settings → Pages → Source: GitHub Actions*, custom domain `rootadmin.io`,
and DNS records for `rootadmin.io` pointing at GitHub Pages.

## Rules

- No third-party scripts, fonts, analytics or cookies. The page CSP is `default-src 'self'`.
- No inline `<script>`, `style=""` or event handlers (`check.mjs` fails on them).
- Claims about features must match the released panel; link the ADR that explains them.
