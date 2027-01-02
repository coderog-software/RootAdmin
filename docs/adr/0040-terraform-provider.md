# 0040. Terraform provider

Date: 2026-12-19
Status: Accepted

## Context

M18 asks for a Terraform provider. Terraform and OpenTofu talk to providers over
their own gRPC plugin protocol, so a real provider needs HashiCorp's plugin
libraries. The project rule is to stay secure and lightweight, with no new
dependencies without the owner's approval.

The REST API had operations (for every change) but read views only for servers.

## Decision

The owner chose (2026-12-19) the official
`terraform-plugin-framework`, in its own Go module `terraform-provider/`. Its
dependencies (gRPC, protobuf, go-plugin) are only in that binary; the panel and
agent gain none. We do not add `terraform-plugin-framework-validators` or
`terraform-plugin-testing`: the one validator we need is a few lines.

The panel gains read-only views: `GET /api/v1/projects`, `/projects/:id`,
`/addons`, `/addons/:id` (`projects:read`) and `/domains/:hostname`
(`servers:read`). They never return env var values, git tokens, webhook
secrets or add-on passwords. Env vars carry `version` (when the value last
changed) so a tool can see a change without reading the value. Tenants are
already refused at authentication.

Every change the provider makes is an operation with a fresh `Idempotency-Key`
and `?wait=`, polled until it finishes, so roles, AI-agent policies,
approvals and the audit trail apply unchanged. Plain `http` panel URLs are
refused unless they are loopback.

Resources: project, env var, add-on, add-on link, domain; data source: server.

## Consequences

- One more binary (~18 MB) with third-party code; CI runs vet, race tests and
  govulncheck on it.
- Terraform state holds configured secrets (env values, git token). The README
  says to encrypt state or use `${secret:NAME}` references.
- Env var drift is detected to the second (the panel's timestamp precision).
- Project settings without an update operation (name, repository, branch,
  server, root directory, git token) replace the project when changed.
- Registry publishing (signing, GoReleaser) is left to M19.
