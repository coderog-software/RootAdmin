/**
 * Top-level areas of RootAdmin, mapped to the plan's modules.
 * Areas whose module is not built yet render a placeholder page.
 */
export const sections = {
  projects: {
    title: 'Projects',
    module: 'M8',
    description: 'Apps connected to Git, with production and preview environments.',
  },
  deployments: {
    title: 'Deployments',
    module: 'M8',
    description: 'Every build and release, with instant rollback.',
  },
  servers: {
    title: 'Servers',
    module: 'M4',
    description: 'Servers running the RootAdmin agent, with health and inventory.',
  },
  domains: {
    title: 'Domains',
    module: 'M6',
    description: 'Custom domains, routing and automatic TLS certificates.',
  },
  databases: {
    title: 'Databases',
    module: 'M10',
    description: 'Postgres, MySQL, Redis and object storage add-ons.',
  },
} as const

export type SectionKey = keyof typeof sections
