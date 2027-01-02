import { randomUUID } from 'node:crypto'
import { beforeCreate } from '@adonisjs/lucid/orm'
import { RunbookRunSchema } from '#database/schema'

export default class RunbookRun extends RunbookRunSchema {
  static table = 'runbook_runs'
  static selfAssignPrimaryKey = true

  @beforeCreate()
  static assignId(row: RunbookRun) {
    row.id ??= randomUUID()
  }

  get operations(): string[] {
    return JSON.parse(this.operationIds) as string[]
  }
}
