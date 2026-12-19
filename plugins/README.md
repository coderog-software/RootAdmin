# Plugins

Plugins extend RootAdmin without forking it: runtimes, DNS providers, billing adapters
and extra MCP tools. The plugin contract
(M18) is in [ADR 0039](../docs/adr/0039-plugins.md).

- [whmcs](whmcs/README.md): WHMCS provisioning module (M17).
- [example-hello](example-hello/README.md): an example plugin built with the
  [plugin SDK](../packages/plugin-sdk/README.md) (M18, ADR 0039).

Plugins are outside services: RootAdmin calls them with signed requests and they act only
through their own scoped token. Install them on the Plugins page.
