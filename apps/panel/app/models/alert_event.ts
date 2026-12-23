import { AlertEventSchema } from '#database/schema'

export default class AlertEvent extends AlertEventSchema {
  static table = 'alert_events'
}
