import { AuditEventSchema } from '#database/schema'

/** Append-only. Write through AuditLog.record(), never directly. */
export default class AuditEvent extends AuditEventSchema {
  static table = 'audit_events'
}
