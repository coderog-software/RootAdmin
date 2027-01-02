import type { ApplicationService } from '@adonisjs/core/types'

/**
 * Starts the operation worker inside the web server process. No Redis:
 * the queue is the operations table, so it survives restarts. Also starts
 * the cron scheduler (M9).
 */
export default class OperationsProvider {
  constructor(protected app: ApplicationService) {}

  protected agentListener?: import('node:https').Server

  async ready() {
    if (this.app.getEnvironment() !== 'web') return
    // Plugin operations (M18) must be known before queued ones run.
    const { syncPlugins, startPluginSync } = await import('#services/plugins')
    await syncPlugins()
    startPluginSync()
    const { default: engine } = await import('#services/operation_engine')
    await engine.recover()
    engine.start()
    const { default: scheduler } = await import('#services/scheduler')
    scheduler.start()

    // Agent mutual TLS listener (M15 part 6), only when AGENT_MTLS_PORT is set.
    const { default: env } = await import('#start/env')
    const port = env.get('AGENT_MTLS_PORT')
    if (port) {
      const { startAgentListener } = await import('#services/agent_tls')
      const server = await this.app.container.make('server')
      this.agentListener = await startAgentListener(
        (req, res) => server.handle(req, res),
        port,
        env.get('AGENT_MTLS_HOST') ?? '0.0.0.0'
      )
    }
  }

  async shutdown() {
    if (this.app.getEnvironment() !== 'web') return
    this.agentListener?.close()
    this.agentListener?.closeAllConnections()
    const { stopPluginSync } = await import('#services/plugins')
    stopPluginSync()
    const { default: scheduler } = await import('#services/scheduler')
    scheduler.stop()
    const { default: engine } = await import('#services/operation_engine')
    await engine.stop()
  }
}
