import encryption from '@adonisjs/core/services/encryption'
import { CopilotMessageSchema } from '#database/schema'
import type { Block } from '#services/copilot/types'

export default class CopilotMessage extends CopilotMessageSchema {
  static table = 'copilot_messages'

  get blocks(): Block[] {
    return JSON.parse(this.content) as Block[]
  }

  setRaw(raw: unknown) {
    this.raw = raw === undefined || raw === null ? null : encryption.encrypt(JSON.stringify(raw))
  }

  revealRaw(): unknown {
    if (!this.raw) return null
    const text = encryption.decrypt<string>(this.raw)
    return text ? JSON.parse(text) : null
  }
}
