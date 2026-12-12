import { randomUUID } from 'node:crypto'
import { beforeCreate } from '@adonisjs/lucid/orm'
import { CopilotConversationSchema } from '#database/schema'

export default class CopilotConversation extends CopilotConversationSchema {
  static table = 'copilot_conversations'
  static selfAssignPrimaryKey = true

  @beforeCreate()
  static assignId(row: CopilotConversation) {
    row.id ??= randomUUID()
  }
}
