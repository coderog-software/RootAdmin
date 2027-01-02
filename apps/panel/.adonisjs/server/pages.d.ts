import '@adonisjs/inertia/types'

import type { VNodeProps, AllowedComponentProps, ComponentInstance } from 'vue'

type ExtractProps<T> = Omit<
  ComponentInstance<T>['$props'],
  keyof VNodeProps | keyof AllowedComponentProps
>

declare module '@adonisjs/inertia/types' {
  export interface InertiaPages {
    'agents/index': ExtractProps<(typeof import('../../inertia/pages/agents/index.vue'))['default']>
    'agents/show': ExtractProps<(typeof import('../../inertia/pages/agents/show.vue'))['default']>
    'approvals/index': ExtractProps<(typeof import('../../inertia/pages/approvals/index.vue'))['default']>
    'auth/invite': ExtractProps<(typeof import('../../inertia/pages/auth/invite.vue'))['default']>
    'auth/link': ExtractProps<(typeof import('../../inertia/pages/auth/link.vue'))['default']>
    'auth/login': ExtractProps<(typeof import('../../inertia/pages/auth/login.vue'))['default']>
    'auth/mfa': ExtractProps<(typeof import('../../inertia/pages/auth/mfa.vue'))['default']>
    'auth/setup': ExtractProps<(typeof import('../../inertia/pages/auth/setup.vue'))['default']>
    'backups/index': ExtractProps<(typeof import('../../inertia/pages/backups/index.vue'))['default']>
    'catalogue/index': ExtractProps<(typeof import('../../inertia/pages/catalogue/index.vue'))['default']>
    'connections/index': ExtractProps<(typeof import('../../inertia/pages/connections/index.vue'))['default']>
    'customers/index': ExtractProps<(typeof import('../../inertia/pages/customers/index.vue'))['default']>
    'customers/show': ExtractProps<(typeof import('../../inertia/pages/customers/show.vue'))['default']>
    'databases/index': ExtractProps<(typeof import('../../inertia/pages/databases/index.vue'))['default']>
    'databases/show': ExtractProps<(typeof import('../../inertia/pages/databases/show.vue'))['default']>
    'domains/index': ExtractProps<(typeof import('../../inertia/pages/domains/index.vue'))['default']>
    'email/index': ExtractProps<(typeof import('../../inertia/pages/email/index.vue'))['default']>
    'email/server': ExtractProps<(typeof import('../../inertia/pages/email/server.vue'))['default']>
    'email/show': ExtractProps<(typeof import('../../inertia/pages/email/show.vue'))['default']>
    'errors/not_found': ExtractProps<(typeof import('../../inertia/pages/errors/not_found.vue'))['default']>
    'errors/server_error': ExtractProps<(typeof import('../../inertia/pages/errors/server_error.vue'))['default']>
    'imports/index': ExtractProps<(typeof import('../../inertia/pages/imports/index.vue'))['default']>
    'mcp_servers/index': ExtractProps<(typeof import('../../inertia/pages/mcp_servers/index.vue'))['default']>
    'monitoring/index': ExtractProps<(typeof import('../../inertia/pages/monitoring/index.vue'))['default']>
    'operations/audit': ExtractProps<(typeof import('../../inertia/pages/operations/audit.vue'))['default']>
    'operations/index': ExtractProps<(typeof import('../../inertia/pages/operations/index.vue'))['default']>
    'operations/show': ExtractProps<(typeof import('../../inertia/pages/operations/show.vue'))['default']>
    'overview': ExtractProps<(typeof import('../../inertia/pages/overview.vue'))['default']>
    'plugins/index': ExtractProps<(typeof import('../../inertia/pages/plugins/index.vue'))['default']>
    'portal/index': ExtractProps<(typeof import('../../inertia/pages/portal/index.vue'))['default']>
    'portal/operation': ExtractProps<(typeof import('../../inertia/pages/portal/operation.vue'))['default']>
    'portal/project': ExtractProps<(typeof import('../../inertia/pages/portal/project.vue'))['default']>
    'projects/build': ExtractProps<(typeof import('../../inertia/pages/projects/build.vue'))['default']>
    'projects/deployments': ExtractProps<(typeof import('../../inertia/pages/projects/deployments.vue'))['default']>
    'projects/index': ExtractProps<(typeof import('../../inertia/pages/projects/index.vue'))['default']>
    'projects/show': ExtractProps<(typeof import('../../inertia/pages/projects/show.vue'))['default']>
    'projects/traffic': ExtractProps<(typeof import('../../inertia/pages/projects/traffic.vue'))['default']>
    'reseller/account': ExtractProps<(typeof import('../../inertia/pages/reseller/account.vue'))['default']>
    'reseller/operation': ExtractProps<(typeof import('../../inertia/pages/reseller/operation.vue'))['default']>
    'resellers/index': ExtractProps<(typeof import('../../inertia/pages/resellers/index.vue'))['default']>
    'resellers/show': ExtractProps<(typeof import('../../inertia/pages/resellers/show.vue'))['default']>
    'runbooks/index': ExtractProps<(typeof import('../../inertia/pages/runbooks/index.vue'))['default']>
    'secrets/index': ExtractProps<(typeof import('../../inertia/pages/secrets/index.vue'))['default']>
    'security/build': ExtractProps<(typeof import('../../inertia/pages/security/build.vue'))['default']>
    'security/index': ExtractProps<(typeof import('../../inertia/pages/security/index.vue'))['default']>
    'servers/index': ExtractProps<(typeof import('../../inertia/pages/servers/index.vue'))['default']>
    'servers/show': ExtractProps<(typeof import('../../inertia/pages/servers/show.vue'))['default']>
    'settings/ai': ExtractProps<(typeof import('../../inertia/pages/settings/ai.vue'))['default']>
    'settings/branding': ExtractProps<(typeof import('../../inertia/pages/settings/branding.vue'))['default']>
    'settings/profile': ExtractProps<(typeof import('../../inertia/pages/settings/profile.vue'))['default']>
    'settings/security': ExtractProps<(typeof import('../../inertia/pages/settings/security.vue'))['default']>
    'settings/sso': ExtractProps<(typeof import('../../inertia/pages/settings/sso.vue'))['default']>
    'settings/team': ExtractProps<(typeof import('../../inertia/pages/settings/team.vue'))['default']>
    'settings/tokens': ExtractProps<(typeof import('../../inertia/pages/settings/tokens.vue'))['default']>
    'settings/updates': ExtractProps<(typeof import('../../inertia/pages/settings/updates.vue'))['default']>
  }
}
