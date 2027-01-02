terraform {
  required_providers {
    rootadmin = { source = "coderog-software/rootadmin" }
  }
}

# Reads ROOTADMIN_URL and ROOTADMIN_TOKEN when url and token are not set.
provider "rootadmin" {}

data "rootadmin_server" "web" {
  id = var.server_id
}

variable "server_id" { type = string }

variable "api_key" {
  type      = string
  sensitive = true
}

resource "rootadmin_project" "shop" {
  name              = "Shop"
  repo_url          = "https://github.com/acme/shop.git"
  branch            = "main"
  server_id         = data.rootadmin_server.web.id
  production_domain = "shop.example.com"
  container_port    = 3000
  health_path       = "/health"
  replicas          = 2
}

resource "rootadmin_env_var" "api_key" {
  project_id = rootadmin_project.shop.id
  key        = "API_KEY"
  value      = var.api_key
}

resource "rootadmin_addon" "cache" {
  name      = "cache"
  kind      = "redis"
  server_id = data.rootadmin_server.web.id
}

resource "rootadmin_addon_link" "cache" {
  addon_id   = rootadmin_addon.cache.id
  project_id = rootadmin_project.shop.id
  prefix     = "CACHE"
}

resource "rootadmin_domain" "status" {
  hostname  = "status.example.com"
  server_id = data.rootadmin_server.web.id
  upstream  = "127.0.0.1:20001"
}

output "slug" { value = rootadmin_project.shop.slug }
output "cache_host" { value = "${rootadmin_addon.cache.host}:${rootadmin_addon.cache.port}" }
