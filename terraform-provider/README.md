# Terraform provider for RootAdmin

Manage RootAdmin with Terraform or OpenTofu: projects, environment variables,
add-ons (databases, caches, S3 storage), add-on links and domains.

The provider only talks to the panel's REST API. Every change is a RootAdmin
operation, so your role, AI-agent policies, approvals and the audit trail all
apply, exactly as in the UI, CLI and MCP.

This is a separate Go module. It uses HashiCorp's
[terraform-plugin-framework](https://github.com/hashicorp/terraform-plugin-framework)
because Terraform talks to providers over its own gRPC protocol. Those
dependencies live only in this binary: the panel and the agent stay free of them.

## Build and use it locally

```sh
cd terraform-provider
CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o ~/.terraform.d/rootadmin/terraform-provider-rootadmin .
```

Point Terraform at it with a CLI config file (`TF_CLI_CONFIG_FILE=dev.tfrc`):

```hcl
provider_installation {
  dev_overrides {
    "coderog-software/rootadmin" = "/home/you/.terraform.d/rootadmin"
  }
  direct {}
}
```

Registry releases come with M19 (Distribution).

## Settings

| Setting | Environment | Notes |
| --- | --- | --- |
| `url` | `ROOTADMIN_URL` | `https://panel.example.com`. Plain `http` only for localhost |
| `token` | `ROOTADMIN_TOKEN` | API token from Settings > API tokens. Sensitive |

Give the token only the scopes your configuration needs:

| Resource | Scopes |
| --- | --- |
| `rootadmin_project`, `rootadmin_env_var` | `projects:read`, `projects:write` |
| `rootadmin_addon`, `rootadmin_addon_link` | `projects:read`, `databases:write` |
| `rootadmin_domain` | `servers:read`, `servers:write` |
| `data.rootadmin_server` | `servers:read` |

An AI agent's token works too. If one of its operations needs a person's
approval, `apply` waits for it (up to the resource timeout) and otherwise
tells you where to approve it.

## Resources

- **`rootadmin_project`**: `name`, `repo_url`, `branch`, `server_id`, `root_dir` and
  `git_token` create a new project when changed. `production_domain`, `preview_domain`,
  `container_port`, `auto_deploy`, `health_path`, `memory_mb`, `cpus`, `replicas` and
  `customer_id` change in place. Builds and deploys still come from pushes or the panel.
  Import with the project id.
- **`rootadmin_env_var`**: one variable (`project_id`, `environment` = `production` or
  `preview`, `key`, `value`). The panel never returns values: it returns when a value last
  changed, and if that moved, the next plan writes your value again. Use `${secret:NAME}`
  to keep a value in the vault instead of in Terraform state. Import with
  `<project id>/<environment>/<KEY>`.
- **`rootadmin_addon`**: `name`, `kind`, `server_id`, `version`, `memory_mb`,
  `customer_id`. Exposes `host`, `port`, `database` and `username`, never passwords.
  Destroying keeps the data volume unless `delete_data_on_destroy = true`.
  Deleting an add-on needs the admin role. Import with the add-on id.
- **`rootadmin_addon_link`**: gives a project an add-on's connection variables, with an
  optional `prefix`. Import with `<project id>/<add-on id>`.
- **`rootadmin_domain`**: routes `hostname` to `upstream` (host:port on the server or a
  private network) on `server_id`, with automatic HTTPS. Import with the hostname.

Data source **`rootadmin_server`** looks a server up by `id` or `name`.

See [examples/main.tf](examples/main.tf).

## State holds secrets

Terraform state contains what you put in your configuration, including env var
values and `git_token`. Keep state encrypted (for example OpenTofu state
encryption or an encrypted backend), or store values in the RootAdmin vault and
reference them as `${secret:NAME}`.

## Tests

```sh
go test -race ./...
```

The unit tests cover the API client (waiting for operations, errors, approvals)
and check every schema. End-to-end runs use a real panel, agent and Terraform.
