import '@adonisjs/core/types/http'

type ParamValue = string | number | bigint | boolean

export type ScannedRoutes = {
  ALL: {
    'brand.logo': { paramsTuple?: []; params?: {} }
    'brand.reseller_logo': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'session.create': { paramsTuple?: []; params?: {} }
    'session.store': { paramsTuple?: []; params?: {} }
    'sso.start': { paramsTuple?: []; params?: {} }
    'sso.callback': { paramsTuple?: []; params?: {} }
    'mfa.challenge': { paramsTuple?: []; params?: {} }
    'mfa.verify': { paramsTuple?: []; params?: {} }
    'setup.create': { paramsTuple?: []; params?: {} }
    'setup.store': { paramsTuple?: []; params?: {} }
    'invite.show': { paramsTuple: [ParamValue]; params: {'token': ParamValue} }
    'invite.accept': { paramsTuple: [ParamValue]; params: {'token': ParamValue} }
    'login_link.show': { paramsTuple: [ParamValue]; params: {'token': ParamValue} }
    'login_link.store': { paramsTuple: [ParamValue]; params: {'token': ParamValue} }
    'overview': { paramsTuple?: []; params?: {} }
    'operations.index': { paramsTuple?: []; params?: {} }
    'operations.store': { paramsTuple?: []; params?: {} }
    'operations.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'operations.cancel': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'operations.approve': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'operations.reject': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'servers.index': { paramsTuple?: []; params?: {} }
    'servers.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'domains.index': { paramsTuple?: []; params?: {} }
    'databases.index': { paramsTuple?: []; params?: {} }
    'backups.index': { paramsTuple?: []; params?: {} }
    'secrets.index': { paramsTuple?: []; params?: {} }
    'security.build': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'databases.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'monitoring.index': { paramsTuple?: []; params?: {} }
    'logs.show': { paramsTuple: [ParamValue,ParamValue]; params: {'kind': ParamValue,'id': ParamValue} }
    'projects.index': { paramsTuple?: []; params?: {} }
    'catalogue.index': { paramsTuple?: []; params?: {} }
    'imports.index': { paramsTuple?: []; params?: {} }
    'imports.preview': { paramsTuple?: []; params?: {} }
    'imports.cpanel': { paramsTuple?: []; params?: {} }
    'imports.cpanel.fetch': { paramsTuple?: []; params?: {} }
    'imports.cpanel.url': { paramsTuple?: []; params?: {} }
    'imports.cpanel.fetch.status': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'deployments.index': { paramsTuple?: []; params?: {} }
    'projects.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'projects.traffic': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'builds.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'builds.log': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'settings.profile': { paramsTuple?: []; params?: {} }
    'settings.profile.update': { paramsTuple?: []; params?: {} }
    'settings.password': { paramsTuple?: []; params?: {} }
    'settings.security': { paramsTuple?: []; params?: {} }
    'settings.mfa.start': { paramsTuple?: []; params?: {} }
    'settings.mfa.confirm': { paramsTuple?: []; params?: {} }
    'settings.mfa.recovery': { paramsTuple?: []; params?: {} }
    'settings.mfa.disable': { paramsTuple?: []; params?: {} }
    'settings.tokens': { paramsTuple?: []; params?: {} }
    'settings.tokens.store': { paramsTuple?: []; params?: {} }
    'settings.tokens.destroy': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'settings.connections': { paramsTuple?: []; params?: {} }
    'settings.connections.destroy': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'oauth.consent': { paramsTuple?: []; params?: {} }
    'oauth.decide': { paramsTuple?: []; params?: {} }
    'copilot.state': { paramsTuple?: []; params?: {} }
    'copilot.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'copilot.destroy': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'copilot.chat': { paramsTuple?: []; params?: {} }
    'copilot.approve': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'copilot.reject': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'settings.team': { paramsTuple?: []; params?: {} }
    'settings.team.invite': { paramsTuple?: []; params?: {} }
    'settings.team.invite.revoke': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'settings.team.role': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'settings.team.toggle': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'servers.store': { paramsTuple?: []; params?: {} }
    'servers.reenroll': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'servers.disable': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'servers.destroy': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'databases.reveal': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'backups.key': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'settings.ai': { paramsTuple?: []; params?: {} }
    'settings.updates': { paramsTuple?: []; params?: {} }
    'settings.updates.store': { paramsTuple?: []; params?: {} }
    'settings.updates.status': { paramsTuple?: []; params?: {} }
    'settings.sso': { paramsTuple?: []; params?: {} }
    'audit.index': { paramsTuple?: []; params?: {} }
    'audit.verify': { paramsTuple?: []; params?: {} }
    'agents.index': { paramsTuple?: []; params?: {} }
    'agents.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'approvals.index': { paramsTuple?: []; params?: {} }
    'runbooks.index': { paramsTuple?: []; params?: {} }
    'mcp_servers.index': { paramsTuple?: []; params?: {} }
    'plugins.index': { paramsTuple?: []; params?: {} }
    'security.index': { paramsTuple?: []; params?: {} }
    'customers.index': { paramsTuple?: []; params?: {} }
    'customers.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'customers.invite': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'resellers.index': { paramsTuple?: []; params?: {} }
    'resellers.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'resellers.invite': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'settings.branding': { paramsTuple?: []; params?: {} }
    'agents.store': { paramsTuple?: []; params?: {} }
    'agents.tokens.store': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'agents.tokens.destroy': { paramsTuple: [ParamValue,ParamValue]; params: {'id': ParamValue,'tokenId': ParamValue} }
    'agents.toggle': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'portal.index': { paramsTuple?: []; params?: {} }
    'portal.projects.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'portal.builds.log': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'portal.logs': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'portal.operations.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'reseller.index': { paramsTuple?: []; params?: {} }
    'reseller.customers.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'reseller.customers.invite': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'reseller.projects.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'reseller.builds.log': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'reseller.logs': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'reseller.account': { paramsTuple?: []; params?: {} }
    'reseller.invite': { paramsTuple?: []; params?: {} }
    'reseller.people.toggle': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'reseller.operations.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'session.destroy': { paramsTuple?: []; params?: {} }
    'api.me': { paramsTuple?: []; params?: {} }
    'api.operations.catalog': { paramsTuple?: []; params?: {} }
    'api.operations.index': { paramsTuple?: []; params?: {} }
    'api.operations.store': { paramsTuple?: []; params?: {} }
    'api.servers.index': { paramsTuple?: []; params?: {} }
    'api.servers.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'api.projects.index': { paramsTuple?: []; params?: {} }
    'api.projects.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'api.addons.index': { paramsTuple?: []; params?: {} }
    'api.addons.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'api.domains.show': { paramsTuple: [ParamValue]; params: {'hostname': ParamValue} }
    'api.operations.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'api.operations.cancel': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'api.billing.login_links': { paramsTuple?: []; params?: {} }
    'agent.enroll': { paramsTuple?: []; params?: {} }
    'agent.heartbeat': { paramsTuple?: []; params?: {} }
    'agent.mtls': { paramsTuple?: []; params?: {} }
    'agent.jobs': { paramsTuple?: []; params?: {} }
    'agent.traffic': { paramsTuple?: []; params?: {} }
    'agent.wake': { paramsTuple?: []; params?: {} }
    'agent.imports.archive': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'agent.jobs.result': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'agent.jobs.log': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'hooks.git': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'oauth.resource': { paramsTuple?: []; params?: {} }
    'oauth.resource.mcp': { paramsTuple?: []; params?: {} }
    'oauth.server': { paramsTuple?: []; params?: {} }
    'oauth.token': { paramsTuple?: []; params?: {} }
    'mcp': { paramsTuple?: []; params?: {} }
    'mcp.get': { paramsTuple?: []; params?: {} }
    'mcp.delete': { paramsTuple?: []; params?: {} }
  }
  GET: {
    'brand.logo': { paramsTuple?: []; params?: {} }
    'brand.reseller_logo': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'session.create': { paramsTuple?: []; params?: {} }
    'sso.start': { paramsTuple?: []; params?: {} }
    'sso.callback': { paramsTuple?: []; params?: {} }
    'mfa.challenge': { paramsTuple?: []; params?: {} }
    'setup.create': { paramsTuple?: []; params?: {} }
    'invite.show': { paramsTuple: [ParamValue]; params: {'token': ParamValue} }
    'login_link.show': { paramsTuple: [ParamValue]; params: {'token': ParamValue} }
    'overview': { paramsTuple?: []; params?: {} }
    'operations.index': { paramsTuple?: []; params?: {} }
    'operations.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'servers.index': { paramsTuple?: []; params?: {} }
    'servers.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'domains.index': { paramsTuple?: []; params?: {} }
    'databases.index': { paramsTuple?: []; params?: {} }
    'backups.index': { paramsTuple?: []; params?: {} }
    'secrets.index': { paramsTuple?: []; params?: {} }
    'security.build': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'databases.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'monitoring.index': { paramsTuple?: []; params?: {} }
    'logs.show': { paramsTuple: [ParamValue,ParamValue]; params: {'kind': ParamValue,'id': ParamValue} }
    'projects.index': { paramsTuple?: []; params?: {} }
    'catalogue.index': { paramsTuple?: []; params?: {} }
    'imports.index': { paramsTuple?: []; params?: {} }
    'imports.cpanel.fetch.status': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'deployments.index': { paramsTuple?: []; params?: {} }
    'projects.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'projects.traffic': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'builds.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'builds.log': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'settings.profile': { paramsTuple?: []; params?: {} }
    'settings.security': { paramsTuple?: []; params?: {} }
    'settings.tokens': { paramsTuple?: []; params?: {} }
    'settings.connections': { paramsTuple?: []; params?: {} }
    'oauth.consent': { paramsTuple?: []; params?: {} }
    'copilot.state': { paramsTuple?: []; params?: {} }
    'copilot.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'settings.team': { paramsTuple?: []; params?: {} }
    'settings.ai': { paramsTuple?: []; params?: {} }
    'settings.updates': { paramsTuple?: []; params?: {} }
    'settings.updates.status': { paramsTuple?: []; params?: {} }
    'settings.sso': { paramsTuple?: []; params?: {} }
    'audit.index': { paramsTuple?: []; params?: {} }
    'agents.index': { paramsTuple?: []; params?: {} }
    'agents.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'approvals.index': { paramsTuple?: []; params?: {} }
    'runbooks.index': { paramsTuple?: []; params?: {} }
    'mcp_servers.index': { paramsTuple?: []; params?: {} }
    'plugins.index': { paramsTuple?: []; params?: {} }
    'security.index': { paramsTuple?: []; params?: {} }
    'customers.index': { paramsTuple?: []; params?: {} }
    'customers.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'resellers.index': { paramsTuple?: []; params?: {} }
    'resellers.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'settings.branding': { paramsTuple?: []; params?: {} }
    'portal.index': { paramsTuple?: []; params?: {} }
    'portal.projects.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'portal.builds.log': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'portal.logs': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'portal.operations.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'reseller.index': { paramsTuple?: []; params?: {} }
    'reseller.customers.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'reseller.projects.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'reseller.builds.log': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'reseller.logs': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'reseller.account': { paramsTuple?: []; params?: {} }
    'reseller.operations.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'api.me': { paramsTuple?: []; params?: {} }
    'api.operations.catalog': { paramsTuple?: []; params?: {} }
    'api.operations.index': { paramsTuple?: []; params?: {} }
    'api.servers.index': { paramsTuple?: []; params?: {} }
    'api.servers.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'api.projects.index': { paramsTuple?: []; params?: {} }
    'api.projects.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'api.addons.index': { paramsTuple?: []; params?: {} }
    'api.addons.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'api.domains.show': { paramsTuple: [ParamValue]; params: {'hostname': ParamValue} }
    'api.operations.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'agent.jobs': { paramsTuple?: []; params?: {} }
    'agent.imports.archive': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'oauth.resource': { paramsTuple?: []; params?: {} }
    'oauth.resource.mcp': { paramsTuple?: []; params?: {} }
    'oauth.server': { paramsTuple?: []; params?: {} }
    'mcp.get': { paramsTuple?: []; params?: {} }
  }
  HEAD: {
    'brand.logo': { paramsTuple?: []; params?: {} }
    'brand.reseller_logo': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'session.create': { paramsTuple?: []; params?: {} }
    'sso.start': { paramsTuple?: []; params?: {} }
    'sso.callback': { paramsTuple?: []; params?: {} }
    'mfa.challenge': { paramsTuple?: []; params?: {} }
    'setup.create': { paramsTuple?: []; params?: {} }
    'invite.show': { paramsTuple: [ParamValue]; params: {'token': ParamValue} }
    'login_link.show': { paramsTuple: [ParamValue]; params: {'token': ParamValue} }
    'overview': { paramsTuple?: []; params?: {} }
    'operations.index': { paramsTuple?: []; params?: {} }
    'operations.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'servers.index': { paramsTuple?: []; params?: {} }
    'servers.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'domains.index': { paramsTuple?: []; params?: {} }
    'databases.index': { paramsTuple?: []; params?: {} }
    'backups.index': { paramsTuple?: []; params?: {} }
    'secrets.index': { paramsTuple?: []; params?: {} }
    'security.build': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'databases.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'monitoring.index': { paramsTuple?: []; params?: {} }
    'logs.show': { paramsTuple: [ParamValue,ParamValue]; params: {'kind': ParamValue,'id': ParamValue} }
    'projects.index': { paramsTuple?: []; params?: {} }
    'catalogue.index': { paramsTuple?: []; params?: {} }
    'imports.index': { paramsTuple?: []; params?: {} }
    'imports.cpanel.fetch.status': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'deployments.index': { paramsTuple?: []; params?: {} }
    'projects.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'projects.traffic': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'builds.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'builds.log': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'settings.profile': { paramsTuple?: []; params?: {} }
    'settings.security': { paramsTuple?: []; params?: {} }
    'settings.tokens': { paramsTuple?: []; params?: {} }
    'settings.connections': { paramsTuple?: []; params?: {} }
    'oauth.consent': { paramsTuple?: []; params?: {} }
    'copilot.state': { paramsTuple?: []; params?: {} }
    'copilot.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'settings.team': { paramsTuple?: []; params?: {} }
    'settings.ai': { paramsTuple?: []; params?: {} }
    'settings.updates': { paramsTuple?: []; params?: {} }
    'settings.updates.status': { paramsTuple?: []; params?: {} }
    'settings.sso': { paramsTuple?: []; params?: {} }
    'audit.index': { paramsTuple?: []; params?: {} }
    'agents.index': { paramsTuple?: []; params?: {} }
    'agents.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'approvals.index': { paramsTuple?: []; params?: {} }
    'runbooks.index': { paramsTuple?: []; params?: {} }
    'mcp_servers.index': { paramsTuple?: []; params?: {} }
    'plugins.index': { paramsTuple?: []; params?: {} }
    'security.index': { paramsTuple?: []; params?: {} }
    'customers.index': { paramsTuple?: []; params?: {} }
    'customers.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'resellers.index': { paramsTuple?: []; params?: {} }
    'resellers.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'settings.branding': { paramsTuple?: []; params?: {} }
    'portal.index': { paramsTuple?: []; params?: {} }
    'portal.projects.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'portal.builds.log': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'portal.logs': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'portal.operations.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'reseller.index': { paramsTuple?: []; params?: {} }
    'reseller.customers.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'reseller.projects.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'reseller.builds.log': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'reseller.logs': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'reseller.account': { paramsTuple?: []; params?: {} }
    'reseller.operations.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'api.me': { paramsTuple?: []; params?: {} }
    'api.operations.catalog': { paramsTuple?: []; params?: {} }
    'api.operations.index': { paramsTuple?: []; params?: {} }
    'api.servers.index': { paramsTuple?: []; params?: {} }
    'api.servers.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'api.projects.index': { paramsTuple?: []; params?: {} }
    'api.projects.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'api.addons.index': { paramsTuple?: []; params?: {} }
    'api.addons.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'api.domains.show': { paramsTuple: [ParamValue]; params: {'hostname': ParamValue} }
    'api.operations.show': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'agent.jobs': { paramsTuple?: []; params?: {} }
    'agent.imports.archive': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'oauth.resource': { paramsTuple?: []; params?: {} }
    'oauth.resource.mcp': { paramsTuple?: []; params?: {} }
    'oauth.server': { paramsTuple?: []; params?: {} }
    'mcp.get': { paramsTuple?: []; params?: {} }
  }
  POST: {
    'session.store': { paramsTuple?: []; params?: {} }
    'mfa.verify': { paramsTuple?: []; params?: {} }
    'setup.store': { paramsTuple?: []; params?: {} }
    'invite.accept': { paramsTuple: [ParamValue]; params: {'token': ParamValue} }
    'login_link.store': { paramsTuple: [ParamValue]; params: {'token': ParamValue} }
    'operations.store': { paramsTuple?: []; params?: {} }
    'operations.cancel': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'operations.approve': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'operations.reject': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'imports.preview': { paramsTuple?: []; params?: {} }
    'imports.cpanel': { paramsTuple?: []; params?: {} }
    'imports.cpanel.fetch': { paramsTuple?: []; params?: {} }
    'imports.cpanel.url': { paramsTuple?: []; params?: {} }
    'settings.mfa.start': { paramsTuple?: []; params?: {} }
    'settings.mfa.confirm': { paramsTuple?: []; params?: {} }
    'settings.mfa.recovery': { paramsTuple?: []; params?: {} }
    'settings.tokens.store': { paramsTuple?: []; params?: {} }
    'oauth.decide': { paramsTuple?: []; params?: {} }
    'copilot.chat': { paramsTuple?: []; params?: {} }
    'copilot.approve': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'copilot.reject': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'settings.team.invite': { paramsTuple?: []; params?: {} }
    'settings.team.toggle': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'servers.store': { paramsTuple?: []; params?: {} }
    'servers.reenroll': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'servers.disable': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'databases.reveal': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'backups.key': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'settings.updates.store': { paramsTuple?: []; params?: {} }
    'audit.verify': { paramsTuple?: []; params?: {} }
    'customers.invite': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'resellers.invite': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'agents.store': { paramsTuple?: []; params?: {} }
    'agents.tokens.store': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'agents.toggle': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'reseller.customers.invite': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'reseller.invite': { paramsTuple?: []; params?: {} }
    'reseller.people.toggle': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'session.destroy': { paramsTuple?: []; params?: {} }
    'api.operations.store': { paramsTuple?: []; params?: {} }
    'api.operations.cancel': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'api.billing.login_links': { paramsTuple?: []; params?: {} }
    'agent.enroll': { paramsTuple?: []; params?: {} }
    'agent.heartbeat': { paramsTuple?: []; params?: {} }
    'agent.mtls': { paramsTuple?: []; params?: {} }
    'agent.traffic': { paramsTuple?: []; params?: {} }
    'agent.wake': { paramsTuple?: []; params?: {} }
    'agent.jobs.result': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'agent.jobs.log': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'hooks.git': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'oauth.token': { paramsTuple?: []; params?: {} }
    'mcp': { paramsTuple?: []; params?: {} }
  }
  PUT: {
    'settings.profile.update': { paramsTuple?: []; params?: {} }
    'settings.password': { paramsTuple?: []; params?: {} }
    'settings.team.role': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
  }
  DELETE: {
    'settings.mfa.disable': { paramsTuple?: []; params?: {} }
    'settings.tokens.destroy': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'settings.connections.destroy': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'copilot.destroy': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'settings.team.invite.revoke': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'servers.destroy': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'agents.tokens.destroy': { paramsTuple: [ParamValue,ParamValue]; params: {'id': ParamValue,'tokenId': ParamValue} }
    'mcp.delete': { paramsTuple?: []; params?: {} }
  }
}
declare module '@adonisjs/core/types/http' {
  export interface RoutesList extends ScannedRoutes {}
}