import { ProcessSchema } from '#database/schema'

export default class Process extends ProcessSchema {
  static table = 'processes'

  get argv(): string[] {
    return JSON.parse(this.command) as string[]
  }
}
