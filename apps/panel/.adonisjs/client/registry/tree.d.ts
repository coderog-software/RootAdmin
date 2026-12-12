/* eslint-disable prettier/prettier */
import type { routes } from './index.ts'

export interface ApiDefinition {
  session: {
    create: typeof routes['session.create']
    store: typeof routes['session.store']
    destroy: typeof routes['session.destroy']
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
  overview: typeof routes['overview']
  section: {
    projects: typeof routes['section.projects']
    deployments: typeof routes['section.deployments']
    servers: typeof routes['section.servers']
    domains: typeof routes['section.domains']
    databases: typeof routes['section.databases']
    operations: typeof routes['section.operations']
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
    team: typeof routes['settings.team'] & {
      invite: typeof routes['settings.team.invite'] & {
        revoke: typeof routes['settings.team.invite.revoke']
      }
      role: typeof routes['settings.team.role']
      toggle: typeof routes['settings.team.toggle']
    }
  }
  agents: {
    index: typeof routes['agents.index']
    store: typeof routes['agents.store']
    tokens: {
      store: typeof routes['agents.tokens.store']
      destroy: typeof routes['agents.tokens.destroy']
    }
    toggle: typeof routes['agents.toggle']
  }
  api: {
    me: typeof routes['api.me']
  }
}
