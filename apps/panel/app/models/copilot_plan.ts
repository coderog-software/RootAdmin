import { randomUUID } from 'node:crypto'
import encryption from '@adonisjs/core/services/encryption'
import { beforeCreate } from '@adonisjs/lucid/orm'
import { CopilotPlanSchema } from '#database/schema'

export default class CopilotPlan extends CopilotPlanSchema {
  static table = 'copilot_plans'
  static selfAssignPrimaryKey = true

  @beforeCreate()
  static assignId(row: CopilotPlan) {
    row.id ??= randomUUID()
  }

  setInput(input: Record<string, unknown>) {
    this.input = encryption.encrypt(JSON.stringify(input))
  }

  revealInput(): Record<string, unknown> {
    const text = encryption.decrypt<string>(this.input)
    return text ? (JSON.parse(text) as Record<string, unknown>) : {}
  }
}
