# ADR 0023: Dependency and image checks with OSV, without a scanner binary

- Status: proposed (2026-12-13)

## Context
M15 asks for vulnerability and package scanning of what RootAdmin deploys. The usual tools
(Trivy, Grype) are large binaries with their own databases (hundreds of MB to download
and refresh on every server). RootAdmin should stay small and keep servers simple.

## Decision
- **The agent lists, the panel checks.** After `docker build`, the agent reads the
  lockfiles in the checkout and the OS package database in the image, and returns the list
  with the build result as compact `[ecosystem, name, version]` entries (capped at 5,000
  app and 3,000 OS packages, under 768 KB).
  - Lockfiles: npm, Yarn (v1 and Berry), pnpm, Composer, requirements*.txt (pinned
    lines), Poetry, uv, Pipfile.lock, Cargo, go.mod, Gemfile.lock. Vendored and
    `node_modules` folders and symlinks are skipped.
  - Images: Debian and Ubuntu (dpkg, including distroless `status.d`) and Alpine (apk),
    using source package names as the advisories do. The image is never run:
    `docker create --network none`, `docker cp`, then `docker rm`.
- **OSV.dev as the database.** The panel sends `querybatch` requests and looks up each
  advisory once (cached for 6 hours, at most 300 per check). Only ecosystems, package names
  and versions leave the panel. `OSV_API_URL` can point at a mirror. Requests go through the
  SSRF-guarded HTTP client.
- **Severity** comes from the CVSS v3 vector (base score computed in the panel), else the
  advisory's own rating (GitHub, Ubuntu priority), else "unrated". Fixed versions come from
  the advisory's ranges for that package.
- **Results live on the build** (`builds.inventory`, `builds.scan`). `project.scan` (member,
  `projects:read`, low risk) checks the build that is live in production, or the latest
  good one.
- **Automatic checks are off by default**, because they send package names to a third
  party. An admin turns them on with `security.scanning.set`. Then every build is checked
  right after it is built, and builds live in production are checked again daily at 03:17
  UTC, since new advisories appear all the time. New critical or high findings on a live
  build raise the `security.vulnerable` alert.

## Consequences
- No scanner binary or vulnerability database on servers, and no new dependency.
- Coverage is what OSV covers. RHEL-family and other images (Oracle Linux, Fedora,
  Amazon Linux) show "not supported yet"; scratch and distroless images without a package
  database show app packages only. Packages installed without a package manager (for
  example a downloaded binary) are not seen.
- Builds made before this change have no package list and must be built again.
- Later: SBOM export (CycloneDX), RPM-based images, and suggested upgrade pull requests.
