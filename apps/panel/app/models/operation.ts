import { randomUUID } from 'node:crypto'
import { beforeCreate } from '@adonisjs/lucid/orm'
import { OperationSchema } from '#database/schema'

export const operationStatuses = [
  'awaiting_approval',
  'queued',
  'running',
  'succeeded',
  'failed',
  'rejected',
  'cancelled',
  'needs_recovery',
] as const
export type OperationStatus = (typeof operationStatuses)[number]

export const finalStatuses: OperationStatus[] = ['succeeded', 'failed', 'rejected', 'cancelled']

export default class Operation extends OperationSchema {
  static table = 'operations'
  static selfAssignPrimaryKey = true

  @beforeCreate()
  static assignId(op: Operation) {
    op.id ??= randomUUID()
  }

  get isFinal() {
    return finalStatuses.includes(this.status as OperationStatus)
  }
}
