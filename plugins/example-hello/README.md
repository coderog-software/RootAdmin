# Example plugin: hello

A minimal RootAdmin plugin built with [`@rootadmin/plugin-sdk`](../../packages/plugin-sdk/README.md).

```sh
node plugins/example-hello/index.mjs
# RootAdmin setup code for plugin "hello": ABCD-EFGH-IJKL
```

In the panel, open **Plugins**, enter the plugin's URL and that setup code. Its operations
appear as `plugin.hello.greet` and `plugin.hello.rebuild` in the Operations catalog, the API,
the CLI and MCP.

On the same server as the panel, tick "It runs on this server or a private network". Anywhere
else, put it behind HTTPS (for example a Caddy site that proxies to it).
