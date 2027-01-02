// Example RootAdmin plugin (M18): run with `node index.mjs`, then install it
// on the Plugins page with its URL and the setup code it prints.
import { createPlugin } from '@rootadmin/plugin-sdk'

const plugin = createPlugin({
  id: 'hello',
  name: 'Hello',
  version: '1.0.0',
  description: 'An example: two operations (one calls back to RootAdmin) and one event hook.',
  // What its token may do. The admin sees this before installing.
  scopes: ['projects:write'],
  stateFile: process.env.STATE_FILE ?? 'hello.state.json',
  operations: {
    greet: {
      title: 'Say hello',
      description: 'Answers with a greeting. Harmless, so low risk.',
      risk: 'low',
      fields: [{ name: 'who', label: 'Who to greet', type: 'text' }],
      run: (input, ctx) => ({ message: `Hello ${input.who}, from ${ctx.actor.name}` }),
    },
    rebuild: {
      title: 'Rebuild a project',
      description: 'Asks RootAdmin to build a project again, as this plugin.',
      risk: 'medium',
      fields: [{ name: 'projectId', label: 'Project id', type: 'text' }],
      // Goes through RootAdmin's API with the plugin's own token: roles,
      // AI-agent policies and approvals apply to it like to anyone.
      run: (input, ctx) => ctx.api.run('project.build', { projectId: input.projectId }),
    },
  },
  events: {
    'deploy.failed': (event) => console.log(`Deploy failed: ${event.subject}: ${event.message}`),
  },
})

const port = Number(process.env.PORT ?? 8787)
await plugin.listen(port, process.env.HOST ?? '127.0.0.1')
console.log(`Hello plugin on http://${process.env.HOST ?? '127.0.0.1'}:${port}`)
