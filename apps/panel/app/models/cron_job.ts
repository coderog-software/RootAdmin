import { CronJobSchema } from '#database/schema'

export default class CronJob extends CronJobSchema {
  static table = 'cron_jobs'

  get argv(): string[] {
    return JSON.parse(this.command) as string[]
  }
}
