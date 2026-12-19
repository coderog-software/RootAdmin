import { UptimeResultSchema } from '#database/schema'

export default class UptimeResult extends UptimeResultSchema {
  static table = 'uptime_results'
}
