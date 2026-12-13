import { randomUUID } from 'node:crypto'
import { beforeCreate } from '@adonisjs/lucid/orm'
import { RunbookSchema } from '#database/schema'

export type RunbookStep = { operation: string; input: Record<string, unknown> }

export default class Runbook extends RunbookSchema {
  static table = 'runbooks'
  static selfAssignPrimaryKey = true

  @beforeCreate()
  static assignId(row: Runbook) {
    row.id ??= randomUUID()
  }

  get stepList(): RunbookStep[] {
    return JSON.parse(this.steps) as RunbookStep[]
  }
}
