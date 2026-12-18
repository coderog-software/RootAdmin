# Plugins

Plugins extend RootAdmin without forking it: runtimes, DNS providers, billing adapters
and extra MCP tools. The plugin contract is defined with the operation registry in
module M3, and the first plugins arrive with modules M6 (DNS) and M17 (billing).

- [whmcs](whmcs/README.md): WHMCS provisioning module (M17).
