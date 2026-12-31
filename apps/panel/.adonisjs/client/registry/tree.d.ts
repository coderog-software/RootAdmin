/* eslint-disable prettier/prettier */
import type { routes } from './index.ts'

export interface ApiDefinition {
  brand: {
    logo: typeof routes['brand.logo']
    resellerLogo: typeof routes['brand.reseller_logo']
  }
  session: {
    create: typeof routes['session.create']
    store: typeof routes['session.store']
    destroy: typeof routes['session.destroy']
  }
  sso: {
    start: typeof routes['sso.start']
    callback: typeof routes['sso.callback']
  }
  mfa: {
    challenge: typeof routes['mfa.challenge']
    verify: typeof routes['mfa.verify']
  }
  setup: {
    create: typeof routes['setup.create']
    store: typeof routes['setup.store']
  }
  invite: {
    show: typeof routes['invite.show']
    accept: typeof routes['invite.accept']
  }
  loginLink: {
    show: typeof routes['login_link.show']
    store: typeof routes['login_link.store']
  }
  overview: typeof routes['overview']
  operations: {
    index: typeof routes['operations.index']
    store: typeof routes['operations.store']
    show: typeof routes['operations.show']
    cancel: typeof routes['operations.cancel']
    approve: typeof routes['operations.approve']
    reject: typeof routes['operations.reject']
  }
  servers: {
    index: typeof routes['servers.index']
    show: typeof routes['servers.show']
    store: typeof routes['servers.store']
    reenroll: typeof routes['servers.reenroll']
    disable: typeof routes['servers.disable']
    destroy: typeof routes['servers.destroy']
  }
  domains: {
    index: typeof routes['domains.index']
  }
  databases: {
    index: typeof routes['databases.index']
    show: typeof routes['databases.show']
    reveal: typeof routes['databases.reveal']
  }
  backups: {
    index: typeof routes['backups.index']
    key: typeof routes['backups.key']
  }
  secrets: {
    index: typeof routes['secrets.index']
  }
  security: {
    build: typeof routes['security.build']
    index: typeof routes['security.index']
  }
  monitoring: {
    index: typeof routes['monitoring.index']
  }
  logs: {
    show: typeof routes['logs.show']
  }
  projects: {
    index: typeof routes['projects.index']
    show: typeof routes['projects.show']
    traffic: typeof routes['projects.traffic']
  }
  catalogue: {
    index: typeof routes['catalogue.index']
  }
  imports: {
    index: typeof routes['imports.index']
    preview: typeof routes['imports.preview']
    cpanel: typeof routes['imports.cpanel'] & {
      fetch: typeof routes['imports.cpanel.fetch'] & {
        status: typeof routes['imports.cpanel.fetch.status']
      }
      url: typeof routes['imports.cpanel.url']
    }
  }
  deployments: {
    index: typeof routes['deployments.index']
  }
  builds: {
    show: typeof routes['builds.show']
    log: typeof routes['builds.log']
  }
  settings: {
    profile: typeof routes['settings.profile'] & {
      update: typeof routes['settings.profile.update']
    }
    password: typeof routes['settings.password']
    security: typeof routes['settings.security']
    mfa: {
      start: typeof routes['settings.mfa.start']
      confirm: typeof routes['settings.mfa.confirm']
      recovery: typeof routes['settings.mfa.recovery']
      disable: typeof routes['settings.mfa.disable']
    }
    tokens: typeof routes['settings.tokens'] & {
      store: typeof routes['settings.tokens.store']
      destroy: typeof routes['settings.tokens.destroy']
    }
    connections: typeof routes['settings.connections'] & {
      destroy: typeof routes['settings.connections.destroy']
    }
    team: typeof routes['settings.team'] & {
      invite: typeof routes['settings.team.invite'] & {
        revoke: typeof routes['settings.team.invite.revoke']
      }
      role: typeof routes['settings.team.role']
      toggle: typeof routes['settings.team.toggle']
    }
    ai: typeof routes['settings.ai']
    updates: typeof routes['settings.updates'] & {
      store: typeof routes['settings.updates.store']
      status: typeof routes['settings.updates.status']
    }
    sso: typeof routes['settings.sso']
    branding: typeof routes['settings.branding']
  }
  oauth: {
    consent: typeof routes['oauth.consent']
    decide: typeof routes['oauth.decide']
    resource: typeof routes['oauth.resource'] & {
      mcp: typeof routes['oauth.resource.mcp']
    }
    server: typeof routes['oauth.server']
    token: typeof routes['oauth.token']
  }
  copilot: {
    state: typeof routes['copilot.state']
    show: typeof routes['copilot.show']
    destroy: typeof routes['copilot.destroy']
    chat: typeof routes['copilot.chat']
    approve: typeof routes['copilot.approve']
    reject: typeof routes['copilot.reject']
  }
  audit: {
    index: typeof routes['audit.index']
    verify: typeof routes['audit.verify']
  }
  agents: {
    index: typeof routes['agents.index']
    show: typeof routes['agents.show']
    store: typeof routes['agents.store']
    tokens: {
      store: typeof routes['agents.tokens.store']
      destroy: typeof routes['agents.tokens.destroy']
    }
    toggle: typeof routes['agents.toggle']
  }
  approvals: {
    index: typeof routes['approvals.index']
  }
  runbooks: {
    index: typeof routes['runbooks.index']
  }
  mcpServers: {
    index: typeof routes['mcp_servers.index']
  }
  plugins: {
    index: typeof routes['plugins.index']
  }
  customers: {
    index: typeof routes['customers.index']
    show: typeof routes['customers.show']
    invite: typeof routes['customers.invite']
  }
  resellers: {
    index: typeof routes['resellers.index']
    show: typeof routes['resellers.show']
    invite: typeof routes['resellers.invite']
  }
  portal: {
    index: typeof routes['portal.index']
    projects: {
      show: typeof routes['portal.projects.show']
    }
    builds: {
      log: typeof routes['portal.builds.log']
    }
    logs: typeof routes['portal.logs']
    operations: {
      show: typeof routes['portal.operations.show']
    }
  }
  reseller: {
    index: typeof routes['reseller.index']
    customers: {
      show: typeof routes['reseller.customers.show']
      invite: typeof routes['reseller.customers.invite']
    }
    projects: {
      show: typeof routes['reseller.projects.show']
    }
    builds: {
      log: typeof routes['reseller.builds.log']
    }
    logs: typeof routes['reseller.logs']
    account: typeof routes['reseller.account']
    invite: typeof routes['reseller.invite']
    people: {
      toggle: typeof routes['reseller.people.toggle']
    }
    operations: {
      show: typeof routes['reseller.operations.show']
    }
  }
  api: {
    me: typeof routes['api.me']
    operations: {
      catalog: typeof routes['api.operations.catalog']
      index: typeof routes['api.operations.index']
      store: typeof routes['api.operations.store']
      show: typeof routes['api.operations.show']
      cancel: typeof routes['api.operations.cancel']
    }
    servers: {
      index: typeof routes['api.servers.index']
      show: typeof routes['api.servers.show']
    }
    projects: {
      index: typeof routes['api.projects.index']
      show: typeof routes['api.projects.show']
    }
    addons: {
      index: typeof routes['api.addons.index']
      show: typeof routes['api.addons.show']
    }
    domains: {
      show: typeof routes['api.domains.show']
    }
    billing: {
      loginLinks: typeof routes['api.billing.login_links']
    }
  }
  agent: {
    enroll: typeof routes['agent.enroll']
    heartbeat: typeof routes['agent.heartbeat']
    mtls: typeof routes['agent.mtls']
    jobs: typeof routes['agent.jobs'] & {
      result: typeof routes['agent.jobs.result']
      log: typeof routes['agent.jobs.log']
    }
    traffic: typeof routes['agent.traffic']
    wake: typeof routes['agent.wake']
    imports: {
      archive: typeof routes['agent.imports.archive']
    }
  }
  hooks: {
    git: typeof routes['hooks.git']
  }
  mcp: typeof routes['mcp'] & {
    get: typeof routes['mcp.get']
    delete: typeof routes['mcp.delete']
  }
}
