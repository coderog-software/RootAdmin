/* eslint-disable prettier/prettier */
import type { routes } from './index.ts'

export interface ApiDefinition {
  session: {
    create: typeof routes['session.create']
    store: typeof routes['session.store']
    destroy: typeof routes['session.destroy']
  }
  setup: {
    create: typeof routes['setup.create']
    store: typeof routes['setup.store']
  }
  overview: typeof routes['overview']
  section: {
    projects: typeof routes['section.projects']
    deployments: typeof routes['section.deployments']
    servers: typeof routes['section.servers']
    domains: typeof routes['section.domains']
    databases: typeof routes['section.databases']
    operations: typeof routes['section.operations']
    agents: typeof routes['section.agents']
    settings: typeof routes['section.settings']
  }
}
