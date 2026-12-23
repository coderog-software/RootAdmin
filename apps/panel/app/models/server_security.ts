import { ServerSecuritySchema } from '#database/schema'
import type { FirewallRule, Finding, SecurityReport } from '#services/security_findings'

export default class ServerSecurity extends ServerSecuritySchema {
  static table = 'server_security'
  static selfAssignPrimaryKey = true

  get reportData(): SecurityReport | null {
    return this.report ? (JSON.parse(this.report) as SecurityReport) : null
  }

  get findingList(): Finding[] {
    return JSON.parse(this.findings ?? '[]') as Finding[]
  }

  get ruleList(): FirewallRule[] {
    return JSON.parse(this.firewallRules ?? '[]') as FirewallRule[]
  }

  static async for(serverId: string) {
    return (
      (await ServerSecurity.find(serverId)) ??
      new ServerSecurity().merge({ serverId, findings: '[]', firewallRules: '[]' })
    )
  }
}
