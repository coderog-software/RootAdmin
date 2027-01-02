# RootAdmin

**Self-hosted, AI-native deployment and server control plane.** Push code and get a live URL
with TLS on your own servers, preview every branch, roll back in one click, and let AI agents
operate it all through MCP under the same permissions and audit trail as people.

> Status: **beta**. Every module on the [roadmap](#roadmap) is built. What is left before 1.0 is
> testing on real servers and a security review, so don't rely on it for production yet.

## Principles

- **Secure and lightweight by default.** Few, pinned dependencies; strict CSP; no open ports
  on managed servers; secure defaults with nothing to switch on.
- **One operation registry, many interfaces.** UI, REST API, CLI and MCP tools all call the
  same typed operations (module M3).
- **AI agents are first-class principals** with scopes, budgets and approval rules. No
  general root shell for AI, ever.

## Repository layout

| Path | What it is |
| --- | --- |
| `apps/panel` | Control plane: AdonisJS (TypeScript) + Inertia + Vue 3 |
| `apps/website` | The rootadmin.io site and docs: static, no dependencies, deployed on each release |
| `packages/ui` | `@rootadmin/ui`: Vue components over the CodeROG Admin Framework |
| `agent` | `rootadmin-agent`: Go, standard library only, outbound connections only |
| `plugins` | First-party plugins: WHMCS billing and an example plugin |
| `packages/cli`, `packages/plugin-sdk` | The `rootadmin` CLI and the SDK for writing plugins |
| `templates` | Starter projects for the template catalogue |
| `terraform-provider` | Terraform and OpenTofu provider (own Go module, HashiCorp plugin framework) |
| `docs/adr` | Architecture decision records |

## Install on a server

On a fresh Debian 12/13 or Ubuntu 22.04/24.04/26.04 server whose domain already points at it:

```sh
curl -fsSL https://github.com/coderog-software/RootAdmin/releases/download/v0.1.0-beta.6/install.sh \
  | sudo sh -s -- --channel beta --domain panel.example.com --email you@example.com
```

RootAdmin is in beta: this installs the newest beta. There is no stable release yet.

It installs the panel, Caddy (automatic HTTPS) and the agent as systemd services, then prints a
one-time setup link for the owner account. Docker is optional: add `--with-docker`, or install
it later from the server's page. Update with `sudo rootadmin-update`
(add `--channel beta` for beta releases) or in the panel under Settings, Updates. To add more servers, open Servers in the panel and run the command it shows. See [docs/install.md](docs/install.md).

## Run it locally

Requires Node.js 24+ and Go 1.24+.

```bash
npm install
cp apps/panel/.env.example apps/panel/.env
cd apps/panel && node ace generate:key && node ace migration:run && cd ../..
npm run dev            # http://localhost:3333 → first visit creates the owner account
```

Checks:

```bash
npm test               # panel tests
npm run typecheck      # panel + ui
npm run lint
npm run agent:test     # go vet + go test
```

## API, MCP and CLI

RootAdmin has a REST API, an MCP server at `/mcp` for AI clients, and a zero-dependency
`rootadmin` CLI. See [docs/api.md](docs/api.md).

## Roadmap

The modules, all in the beta: M0 Foundations, M1 UI shell, M2 Identity, M3 Operation engine,
M4 Server agent, M5 API/CLI/MCP, M6 Edge and TLS, M7 Git and builds, M8 Deployments and
previews, M9 Runtimes, M10 Databases, M11 Observability, M12 Backups, M13 AI copilot,
M14 Agent platform, M15 Security centre, M16 Fleet, M17 Hosting and billing,
M18 Ecosystem, M19 Distribution.

## Security

Please report vulnerabilities privately; see [SECURITY.md](SECURITY.md).

## License

[Apache-2.0](LICENSE). The licence may change to an open-core model before the first
stable release; see `docs/adr/0005-licence.md`.
