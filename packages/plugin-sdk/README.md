# @rootadmin/plugin-sdk

Write plugins for CodeROG RootAdmin in a few lines of JavaScript. Zero dependencies, Node 22+.

A plugin is its own small HTTP service. RootAdmin never runs plugin code: it calls the
plugin with signed requests, and the plugin acts on RootAdmin only through the token it gets
when it is installed (ADR 0039).

```js
import { createPlugin } from '@rootadmin/plugin-sdk'

const plugin = createPlugin({
  id: 'hello',                     // a-z, 0-9 and _; operations become plugin.hello.<name>
  name: 'Hello',
  version: '1.0.0',
  scopes: ['projects:read'],       // what its token may do (member-level scopes only)
  operations: {
    greet: {
      title: 'Say hello',
      risk: 'low',                 // low | medium | high: drives approvals for AI agents
      fields: [{ name: 'who', label: 'Who', type: 'text' }],
      run: (input, ctx) => ({ message: `Hello ${input.who}` }),
    },
  },
  events: { 'deploy.failed': (event) => console.log(event.message) },
})
await plugin.listen(8787)
```

## The protocol (any language can implement it)

| Request | What |
| --- | --- |
| `GET /rootadmin-plugin.json` | The manifest: `protocol`, `id`, `name`, `version`, `scopes`, `operations[]` (`name`, `title`, `description`, `risk`, `minRole`, `fields`, `timeoutSeconds`), `events[]` |
| `POST /connect` | Once: `{setupCode, pluginId, secret, token, panelUrl}`. Accept only with the setup code the plugin printed, then refuse further pairing (409) |
| `POST /operations/<name>` | Signed. `{operation: {id, name}, input, actor}`. Answer `200 {"result": ...}` or an error status with `{"error": "..."}` |
| `POST /events` | Signed. `{event, subject, serverId, state, message, at}` |

Signed requests carry `X-RootAdmin-Plugin` (the plugin id RootAdmin gave), a unique
`X-RootAdmin-Delivery` id, and `X-RootAdmin-Signature: t=<unix>,v1=<hex>` where `v1` is the
HMAC-SHA256 of `"<t>.<path>.<body>"` with the secret. Refuse anything older than 5 minutes,
a delivery id seen before, or a bad signature.

The SDK stores the pairing in `stateFile` (mode 0600). Delete it to pair again.
