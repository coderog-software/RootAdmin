---
title: Terraform and OpenTofu
description: Manage projects, environment variables, add-ons, links and domains as code.
group: Guides
order: 81
---

The RootAdmin provider works with Terraform and OpenTofu. It only talks to the panel's REST API, so every change is a RootAdmin operation: your role, AI-agent policies, approvals and the audit trail all apply, as in the UI.

## Get the provider

Each release includes provider builds for Linux, macOS and Windows (`terraform-provider-rootadmin_<version>_<os>_<arch>.zip`) on the [install page](/install/#downloads). Unpack it into a folder and point Terraform at it with a CLI config file (`TF_CLI_CONFIG_FILE=dev.tfrc`):

```hcl
provider_installation {
  dev_overrides {
    "coderog-software/rootadmin" = "/home/you/.terraform.d/rootadmin"
  }
  direct {}
}
```

A signed release in the public Terraform registry is planned.

## Configure

```hcl
provider "rootadmin" {
  url = "https://panel.example.com"   # or ROOTADMIN_URL
  # token from ROOTADMIN_TOKEN
}
```

## Resources

| Resource | What it manages |
| --- | --- |
| `rootadmin_project` | A project: repository, branch, server, settings |
| `rootadmin_env_var` | One environment variable of a project |
| `rootadmin_addon` | A database, cache or S3 storage add-on |
| `rootadmin_addon_link` | A link between an add-on and a project |
| `rootadmin_domain` | A domain routed to an app on a server |
| `rootadmin_server` (data source) | Look up a server by name |

See the [provider reference](/docs/reference/terraform-provider/) for every attribute and an example.
