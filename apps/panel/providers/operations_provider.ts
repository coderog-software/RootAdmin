import type { ApplicationService } from '@adonisjs/core/types'

/**
 * Starts the operation worker inside the web server process. No Redis:
 * the queue is the operations table, so it survives restarts. Also starts
 * the cron scheduler (M9).
 */
export default class OperationsProvider {
  constructor(protected app: ApplicationService) {}

  async ready() {
    if (this.app.getEnvironment() !== 'web') return
    const { default: engine } = await import('#services/operation_engine')
    await engine.recover()
    engine.start()
    const { default: scheduler } = await import('#services/scheduler')
    scheduler.start()
  }

  async shutdown() {
    if (this.app.getEnvironment() !== 'web') return
    const { default: scheduler } = await import('#services/scheduler')
    scheduler.stop()
    const { default: engine } = await import('#services/operation_engine')
    await engine.stop()
  }
}
