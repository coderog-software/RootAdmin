import { AgentPolicySchema } from '#database/schema'
import {
  AUTO_RUN_LEVELS,
  DEFAULT_AGENT_POLICY,
  type AgentPolicy as Policy,
  type AutoRunLevel,
} from '#app/operations/policy'

export default class AgentPolicy extends AgentPolicySchema {
  static table = 'agent_policies'
  static selfAssignPrimaryKey = true

  toPolicy(): Policy {
    const level = this.autoRunMaxRisk as AutoRunLevel
    return {
      operations: this.operations ? (JSON.parse(this.operations) as string[]) : null,
      autoRunMaxRisk: AUTO_RUN_LEVELS.includes(level) ? level : 'none',
      dailyLimit: this.dailyLimit,
    }
  }

  /** The agent's policy, or the default for agents that have none saved. */
  static async for(userId: number): Promise<Policy> {
    const row = await AgentPolicy.find(userId)
    return row ? row.toPolicy() : { ...DEFAULT_AGENT_POLICY }
  }
}
