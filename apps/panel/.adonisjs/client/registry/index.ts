/* eslint-disable prettier/prettier */
import type { AdonisEndpoint } from '@tuyau/core/types'
import type { Registry } from './schema.d.ts'
import type { ApiDefinition } from './tree.d.ts'

export type { Route, Path } from './schema.d.ts'

const placeholder: any = {}

const routes = {
  'session.create': {
    methods: ["GET","HEAD"],
    pattern: '/login',
    tokens: [[0,"login"]],
    types: placeholder as Registry['session.create']['types'],
  },
  'session.store': {
    methods: ["POST"],
    pattern: '/login',
    tokens: [[0,"login"]],
    types: placeholder as Registry['session.store']['types'],
  },
  'sso.start': {
    methods: ["GET","HEAD"],
    pattern: '/login/sso',
    tokens: [[0,"login"],[0,"sso"]],
    types: placeholder as Registry['sso.start']['types'],
  },
  'sso.callback': {
    methods: ["GET","HEAD"],
    pattern: '/login/sso/callback',
    tokens: [[0,"login"],[0,"sso"],[0,"callback"]],
    types: placeholder as Registry['sso.callback']['types'],
  },
  'mfa.challenge': {
    methods: ["GET","HEAD"],
    pattern: '/login/verify',
    tokens: [[0,"login"],[0,"verify"]],
    types: placeholder as Registry['mfa.challenge']['types'],
  },
  'mfa.verify': {
    methods: ["POST"],
    pattern: '/login/verify',
    tokens: [[0,"login"],[0,"verify"]],
    types: placeholder as Registry['mfa.verify']['types'],
  },
  'setup.create': {
    methods: ["GET","HEAD"],
    pattern: '/setup',
    tokens: [[0,"setup"]],
    types: placeholder as Registry['setup.create']['types'],
  },
  'setup.store': {
    methods: ["POST"],
    pattern: '/setup',
    tokens: [[0,"setup"]],
    types: placeholder as Registry['setup.store']['types'],
  },
  'invite.show': {
    methods: ["GET","HEAD"],
    pattern: '/invite/:token',
    tokens: [[0,"invite"],[1,"token"]],
    types: placeholder as Registry['invite.show']['types'],
  },
  'invite.accept': {
    methods: ["POST"],
    pattern: '/invite/:token',
    tokens: [[0,"invite"],[1,"token"]],
    types: placeholder as Registry['invite.accept']['types'],
  },
  'overview': {
    methods: ["GET","HEAD"],
    pattern: '/overview',
    tokens: [[0,"overview"]],
    types: placeholder as Registry['overview']['types'],
  },
  'operations.index': {
    methods: ["GET","HEAD"],
    pattern: '/operations',
    tokens: [[0,"operations"]],
    types: placeholder as Registry['operations.index']['types'],
  },
  'operations.store': {
    methods: ["POST"],
    pattern: '/operations',
    tokens: [[0,"operations"]],
    types: placeholder as Registry['operations.store']['types'],
  },
  'operations.show': {
    methods: ["GET","HEAD"],
    pattern: '/operations/:id',
    tokens: [[0,"operations"],[1,"id"]],
    types: placeholder as Registry['operations.show']['types'],
  },
  'operations.cancel': {
    methods: ["POST"],
    pattern: '/operations/:id/cancel',
    tokens: [[0,"operations"],[1,"id"],[0,"cancel"]],
    types: placeholder as Registry['operations.cancel']['types'],
  },
  'servers.index': {
    methods: ["GET","HEAD"],
    pattern: '/servers',
    tokens: [[0,"servers"]],
    types: placeholder as Registry['servers.index']['types'],
  },
  'servers.show': {
    methods: ["GET","HEAD"],
    pattern: '/servers/:id',
    tokens: [[0,"servers"],[1,"id"]],
    types: placeholder as Registry['servers.show']['types'],
  },
  'domains.index': {
    methods: ["GET","HEAD"],
    pattern: '/domains',
    tokens: [[0,"domains"]],
    types: placeholder as Registry['domains.index']['types'],
  },
  'databases.index': {
    methods: ["GET","HEAD"],
    pattern: '/databases',
    tokens: [[0,"databases"]],
    types: placeholder as Registry['databases.index']['types'],
  },
  'backups.index': {
    methods: ["GET","HEAD"],
    pattern: '/backups',
    tokens: [[0,"backups"]],
    types: placeholder as Registry['backups.index']['types'],
  },
  'secrets.index': {
    methods: ["GET","HEAD"],
    pattern: '/secrets',
    tokens: [[0,"secrets"]],
    types: placeholder as Registry['secrets.index']['types'],
  },
  'security.build': {
    methods: ["GET","HEAD"],
    pattern: '/security/builds/:id',
    tokens: [[0,"security"],[0,"builds"],[1,"id"]],
    types: placeholder as Registry['security.build']['types'],
  },
  'databases.show': {
    methods: ["GET","HEAD"],
    pattern: '/databases/:id',
    tokens: [[0,"databases"],[1,"id"]],
    types: placeholder as Registry['databases.show']['types'],
  },
  'monitoring.index': {
    methods: ["GET","HEAD"],
    pattern: '/monitoring',
    tokens: [[0,"monitoring"]],
    types: placeholder as Registry['monitoring.index']['types'],
  },
  'logs.show': {
    methods: ["GET","HEAD"],
    pattern: '/logs/:kind/:id',
    tokens: [[0,"logs"],[1,"kind"],[1,"id"]],
    types: placeholder as Registry['logs.show']['types'],
  },
  'projects.index': {
    methods: ["GET","HEAD"],
    pattern: '/projects',
    tokens: [[0,"projects"]],
    types: placeholder as Registry['projects.index']['types'],
  },
  'deployments.index': {
    methods: ["GET","HEAD"],
    pattern: '/deployments',
    tokens: [[0,"deployments"]],
    types: placeholder as Registry['deployments.index']['types'],
  },
  'projects.show': {
    methods: ["GET","HEAD"],
    pattern: '/projects/:id',
    tokens: [[0,"projects"],[1,"id"]],
    types: placeholder as Registry['projects.show']['types'],
  },
  'projects.traffic': {
    methods: ["GET","HEAD"],
    pattern: '/projects/:id/traffic',
    tokens: [[0,"projects"],[1,"id"],[0,"traffic"]],
    types: placeholder as Registry['projects.traffic']['types'],
  },
  'builds.show': {
    methods: ["GET","HEAD"],
    pattern: '/builds/:id',
    tokens: [[0,"builds"],[1,"id"]],
    types: placeholder as Registry['builds.show']['types'],
  },
  'builds.log': {
    methods: ["GET","HEAD"],
    pattern: '/builds/:id/log',
    tokens: [[0,"builds"],[1,"id"],[0,"log"]],
    types: placeholder as Registry['builds.log']['types'],
  },
  'settings.profile': {
    methods: ["GET","HEAD"],
    pattern: '/settings',
    tokens: [[0,"settings"]],
    types: placeholder as Registry['settings.profile']['types'],
  },
  'settings.profile.update': {
    methods: ["PUT"],
    pattern: '/settings/profile',
    tokens: [[0,"settings"],[0,"profile"]],
    types: placeholder as Registry['settings.profile.update']['types'],
  },
  'settings.password': {
    methods: ["PUT"],
    pattern: '/settings/password',
    tokens: [[0,"settings"],[0,"password"]],
    types: placeholder as Registry['settings.password']['types'],
  },
  'settings.security': {
    methods: ["GET","HEAD"],
    pattern: '/settings/security',
    tokens: [[0,"settings"],[0,"security"]],
    types: placeholder as Registry['settings.security']['types'],
  },
  'settings.mfa.start': {
    methods: ["POST"],
    pattern: '/settings/security/mfa',
    tokens: [[0,"settings"],[0,"security"],[0,"mfa"]],
    types: placeholder as Registry['settings.mfa.start']['types'],
  },
  'settings.mfa.confirm': {
    methods: ["POST"],
    pattern: '/settings/security/mfa/confirm',
    tokens: [[0,"settings"],[0,"security"],[0,"mfa"],[0,"confirm"]],
    types: placeholder as Registry['settings.mfa.confirm']['types'],
  },
  'settings.mfa.recovery': {
    methods: ["POST"],
    pattern: '/settings/security/mfa/recovery',
    tokens: [[0,"settings"],[0,"security"],[0,"mfa"],[0,"recovery"]],
    types: placeholder as Registry['settings.mfa.recovery']['types'],
  },
  'settings.mfa.disable': {
    methods: ["DELETE"],
    pattern: '/settings/security/mfa',
    tokens: [[0,"settings"],[0,"security"],[0,"mfa"]],
    types: placeholder as Registry['settings.mfa.disable']['types'],
  },
  'settings.tokens': {
    methods: ["GET","HEAD"],
    pattern: '/settings/tokens',
    tokens: [[0,"settings"],[0,"tokens"]],
    types: placeholder as Registry['settings.tokens']['types'],
  },
  'settings.tokens.store': {
    methods: ["POST"],
    pattern: '/settings/tokens',
    tokens: [[0,"settings"],[0,"tokens"]],
    types: placeholder as Registry['settings.tokens.store']['types'],
  },
  'settings.tokens.destroy': {
    methods: ["DELETE"],
    pattern: '/settings/tokens/:id',
    tokens: [[0,"settings"],[0,"tokens"],[1,"id"]],
    types: placeholder as Registry['settings.tokens.destroy']['types'],
  },
  'copilot.state': {
    methods: ["GET","HEAD"],
    pattern: '/copilot/state',
    tokens: [[0,"copilot"],[0,"state"]],
    types: placeholder as Registry['copilot.state']['types'],
  },
  'copilot.show': {
    methods: ["GET","HEAD"],
    pattern: '/copilot/conversations/:id',
    tokens: [[0,"copilot"],[0,"conversations"],[1,"id"]],
    types: placeholder as Registry['copilot.show']['types'],
  },
  'copilot.destroy': {
    methods: ["DELETE"],
    pattern: '/copilot/conversations/:id',
    tokens: [[0,"copilot"],[0,"conversations"],[1,"id"]],
    types: placeholder as Registry['copilot.destroy']['types'],
  },
  'copilot.chat': {
    methods: ["POST"],
    pattern: '/copilot/chat',
    tokens: [[0,"copilot"],[0,"chat"]],
    types: placeholder as Registry['copilot.chat']['types'],
  },
  'copilot.approve': {
    methods: ["POST"],
    pattern: '/copilot/plans/:id/approve',
    tokens: [[0,"copilot"],[0,"plans"],[1,"id"],[0,"approve"]],
    types: placeholder as Registry['copilot.approve']['types'],
  },
  'copilot.reject': {
    methods: ["POST"],
    pattern: '/copilot/plans/:id/reject',
    tokens: [[0,"copilot"],[0,"plans"],[1,"id"],[0,"reject"]],
    types: placeholder as Registry['copilot.reject']['types'],
  },
  'settings.team': {
    methods: ["GET","HEAD"],
    pattern: '/settings/team',
    tokens: [[0,"settings"],[0,"team"]],
    types: placeholder as Registry['settings.team']['types'],
  },
  'settings.team.invite': {
    methods: ["POST"],
    pattern: '/settings/team/invites',
    tokens: [[0,"settings"],[0,"team"],[0,"invites"]],
    types: placeholder as Registry['settings.team.invite']['types'],
  },
  'settings.team.invite.revoke': {
    methods: ["DELETE"],
    pattern: '/settings/team/invites/:id',
    tokens: [[0,"settings"],[0,"team"],[0,"invites"],[1,"id"]],
    types: placeholder as Registry['settings.team.invite.revoke']['types'],
  },
  'settings.team.role': {
    methods: ["PUT"],
    pattern: '/settings/team/:id/role',
    tokens: [[0,"settings"],[0,"team"],[1,"id"],[0,"role"]],
    types: placeholder as Registry['settings.team.role']['types'],
  },
  'settings.team.toggle': {
    methods: ["POST"],
    pattern: '/settings/team/:id/toggle',
    tokens: [[0,"settings"],[0,"team"],[1,"id"],[0,"toggle"]],
    types: placeholder as Registry['settings.team.toggle']['types'],
  },
  'servers.store': {
    methods: ["POST"],
    pattern: '/servers',
    tokens: [[0,"servers"]],
    types: placeholder as Registry['servers.store']['types'],
  },
  'servers.reenroll': {
    methods: ["POST"],
    pattern: '/servers/:id/reenroll',
    tokens: [[0,"servers"],[1,"id"],[0,"reenroll"]],
    types: placeholder as Registry['servers.reenroll']['types'],
  },
  'servers.disable': {
    methods: ["POST"],
    pattern: '/servers/:id/disable',
    tokens: [[0,"servers"],[1,"id"],[0,"disable"]],
    types: placeholder as Registry['servers.disable']['types'],
  },
  'servers.destroy': {
    methods: ["DELETE"],
    pattern: '/servers/:id',
    tokens: [[0,"servers"],[1,"id"]],
    types: placeholder as Registry['servers.destroy']['types'],
  },
  'databases.reveal': {
    methods: ["POST"],
    pattern: '/databases/:id/reveal',
    tokens: [[0,"databases"],[1,"id"],[0,"reveal"]],
    types: placeholder as Registry['databases.reveal']['types'],
  },
  'backups.key': {
    methods: ["POST"],
    pattern: '/backups/targets/:id/key',
    tokens: [[0,"backups"],[0,"targets"],[1,"id"],[0,"key"]],
    types: placeholder as Registry['backups.key']['types'],
  },
  'settings.ai': {
    methods: ["GET","HEAD"],
    pattern: '/settings/ai',
    tokens: [[0,"settings"],[0,"ai"]],
    types: placeholder as Registry['settings.ai']['types'],
  },
  'settings.sso': {
    methods: ["GET","HEAD"],
    pattern: '/settings/sso',
    tokens: [[0,"settings"],[0,"sso"]],
    types: placeholder as Registry['settings.sso']['types'],
  },
  'audit.index': {
    methods: ["GET","HEAD"],
    pattern: '/audit',
    tokens: [[0,"audit"]],
    types: placeholder as Registry['audit.index']['types'],
  },
  'audit.verify': {
    methods: ["POST"],
    pattern: '/audit/verify',
    tokens: [[0,"audit"],[0,"verify"]],
    types: placeholder as Registry['audit.verify']['types'],
  },
  'operations.approve': {
    methods: ["POST"],
    pattern: '/operations/:id/approve',
    tokens: [[0,"operations"],[1,"id"],[0,"approve"]],
    types: placeholder as Registry['operations.approve']['types'],
  },
  'operations.reject': {
    methods: ["POST"],
    pattern: '/operations/:id/reject',
    tokens: [[0,"operations"],[1,"id"],[0,"reject"]],
    types: placeholder as Registry['operations.reject']['types'],
  },
  'agents.index': {
    methods: ["GET","HEAD"],
    pattern: '/agents',
    tokens: [[0,"agents"]],
    types: placeholder as Registry['agents.index']['types'],
  },
  'agents.show': {
    methods: ["GET","HEAD"],
    pattern: '/agents/:id',
    tokens: [[0,"agents"],[1,"id"]],
    types: placeholder as Registry['agents.show']['types'],
  },
  'approvals.index': {
    methods: ["GET","HEAD"],
    pattern: '/approvals',
    tokens: [[0,"approvals"]],
    types: placeholder as Registry['approvals.index']['types'],
  },
  'runbooks.index': {
    methods: ["GET","HEAD"],
    pattern: '/runbooks',
    tokens: [[0,"runbooks"]],
    types: placeholder as Registry['runbooks.index']['types'],
  },
  'mcp_servers.index': {
    methods: ["GET","HEAD"],
    pattern: '/mcp-tools',
    tokens: [[0,"mcp-tools"]],
    types: placeholder as Registry['mcp_servers.index']['types'],
  },
  'security.index': {
    methods: ["GET","HEAD"],
    pattern: '/security',
    tokens: [[0,"security"]],
    types: placeholder as Registry['security.index']['types'],
  },
  'agents.store': {
    methods: ["POST"],
    pattern: '/agents',
    tokens: [[0,"agents"]],
    types: placeholder as Registry['agents.store']['types'],
  },
  'agents.tokens.store': {
    methods: ["POST"],
    pattern: '/agents/:id/tokens',
    tokens: [[0,"agents"],[1,"id"],[0,"tokens"]],
    types: placeholder as Registry['agents.tokens.store']['types'],
  },
  'agents.tokens.destroy': {
    methods: ["DELETE"],
    pattern: '/agents/:id/tokens/:tokenId',
    tokens: [[0,"agents"],[1,"id"],[0,"tokens"],[1,"tokenId"]],
    types: placeholder as Registry['agents.tokens.destroy']['types'],
  },
  'agents.toggle': {
    methods: ["POST"],
    pattern: '/agents/:id/toggle',
    tokens: [[0,"agents"],[1,"id"],[0,"toggle"]],
    types: placeholder as Registry['agents.toggle']['types'],
  },
  'session.destroy': {
    methods: ["POST"],
    pattern: '/logout',
    tokens: [[0,"logout"]],
    types: placeholder as Registry['session.destroy']['types'],
  },
  'api.me': {
    methods: ["GET","HEAD"],
    pattern: '/api/v1/me',
    tokens: [[0,"api"],[0,"v1"],[0,"me"]],
    types: placeholder as Registry['api.me']['types'],
  },
  'api.operations.catalog': {
    methods: ["GET","HEAD"],
    pattern: '/api/v1/operations/catalog',
    tokens: [[0,"api"],[0,"v1"],[0,"operations"],[0,"catalog"]],
    types: placeholder as Registry['api.operations.catalog']['types'],
  },
  'api.operations.index': {
    methods: ["GET","HEAD"],
    pattern: '/api/v1/operations',
    tokens: [[0,"api"],[0,"v1"],[0,"operations"]],
    types: placeholder as Registry['api.operations.index']['types'],
  },
  'api.operations.store': {
    methods: ["POST"],
    pattern: '/api/v1/operations',
    tokens: [[0,"api"],[0,"v1"],[0,"operations"]],
    types: placeholder as Registry['api.operations.store']['types'],
  },
  'api.servers.index': {
    methods: ["GET","HEAD"],
    pattern: '/api/v1/servers',
    tokens: [[0,"api"],[0,"v1"],[0,"servers"]],
    types: placeholder as Registry['api.servers.index']['types'],
  },
  'api.servers.show': {
    methods: ["GET","HEAD"],
    pattern: '/api/v1/servers/:id',
    tokens: [[0,"api"],[0,"v1"],[0,"servers"],[1,"id"]],
    types: placeholder as Registry['api.servers.show']['types'],
  },
  'api.operations.show': {
    methods: ["GET","HEAD"],
    pattern: '/api/v1/operations/:id',
    tokens: [[0,"api"],[0,"v1"],[0,"operations"],[1,"id"]],
    types: placeholder as Registry['api.operations.show']['types'],
  },
  'api.operations.cancel': {
    methods: ["POST"],
    pattern: '/api/v1/operations/:id/cancel',
    tokens: [[0,"api"],[0,"v1"],[0,"operations"],[1,"id"],[0,"cancel"]],
    types: placeholder as Registry['api.operations.cancel']['types'],
  },
  'agent.enroll': {
    methods: ["POST"],
    pattern: '/agent/v1/enroll',
    tokens: [[0,"agent"],[0,"v1"],[0,"enroll"]],
    types: placeholder as Registry['agent.enroll']['types'],
  },
  'agent.heartbeat': {
    methods: ["POST"],
    pattern: '/agent/v1/heartbeat',
    tokens: [[0,"agent"],[0,"v1"],[0,"heartbeat"]],
    types: placeholder as Registry['agent.heartbeat']['types'],
  },
  'agent.jobs': {
    methods: ["GET","HEAD"],
    pattern: '/agent/v1/jobs',
    tokens: [[0,"agent"],[0,"v1"],[0,"jobs"]],
    types: placeholder as Registry['agent.jobs']['types'],
  },
  'agent.traffic': {
    methods: ["POST"],
    pattern: '/agent/v1/traffic',
    tokens: [[0,"agent"],[0,"v1"],[0,"traffic"]],
    types: placeholder as Registry['agent.traffic']['types'],
  },
  'agent.jobs.result': {
    methods: ["POST"],
    pattern: '/agent/v1/jobs/:id',
    tokens: [[0,"agent"],[0,"v1"],[0,"jobs"],[1,"id"]],
    types: placeholder as Registry['agent.jobs.result']['types'],
  },
  'agent.jobs.log': {
    methods: ["POST"],
    pattern: '/agent/v1/jobs/:id/log',
    tokens: [[0,"agent"],[0,"v1"],[0,"jobs"],[1,"id"],[0,"log"]],
    types: placeholder as Registry['agent.jobs.log']['types'],
  },
  'hooks.git': {
    methods: ["POST"],
    pattern: '/hooks/git/:id',
    tokens: [[0,"hooks"],[0,"git"],[1,"id"]],
    types: placeholder as Registry['hooks.git']['types'],
  },
  'mcp': {
    methods: ["POST"],
    pattern: '/mcp',
    tokens: [[0,"mcp"]],
    types: placeholder as Registry['mcp']['types'],
  },
  'mcp.get': {
    methods: ["GET","HEAD"],
    pattern: '/mcp',
    tokens: [[0,"mcp"]],
    types: placeholder as Registry['mcp.get']['types'],
  },
  'mcp.delete': {
    methods: ["DELETE"],
    pattern: '/mcp',
    tokens: [[0,"mcp"]],
    types: placeholder as Registry['mcp.delete']['types'],
  },
} as const satisfies Record<string, AdonisEndpoint>

export { routes }

export const registry = {
  routes,
  $tree: {} as ApiDefinition,
}

declare module '@tuyau/core/types' {
  export interface UserRegistry {
    routes: typeof routes
    $tree: ApiDefinition
  }
}
