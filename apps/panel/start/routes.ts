/*
|--------------------------------------------------------------------------
| Routes
|--------------------------------------------------------------------------
*/
import { middleware } from '#start/kernel'
import { controllers } from '#generated/controllers'
import router from '@adonisjs/core/services/router'
import {
  authThrottle,
  mfaThrottle,
  ssoThrottle,
  appThrottle,
  apiThrottle,
  agentThrottle,
  enrollThrottle,
  hookThrottle,
  oauthThrottle,
} from '#start/limiter'

router.get('/', ({ response }) => response.redirect().toRoute('overview'))

// White-label logos (M17 part 3): public, so the sign-in page can show them.
router
  .group(() => {
    router.get('/brand/logo', [controllers.Brand, 'panelLogo']).as('brand.logo')
    router
      .get('/brand/logo/:id', [controllers.Brand, 'resellerLogo'])
      .as('brand.reseller_logo')
      .where('id', router.matchers.uuid())
  })
  .use(appThrottle)

// Unauthenticated: sign-in, second factor, one-time owner setup, invites.
router
  .group(() => {
    router.get('login', [controllers.Session, 'create']).as('session.create')
    router.post('login', [controllers.Session, 'store']).as('session.store').use(authThrottle)
    router.get('login/sso', [controllers.Sso, 'start']).as('sso.start').use(ssoThrottle)
    // The provider sends people to /login/sso/callback, which landing_middleware answers.
    router.get('login/sso/finish', [controllers.Sso, 'finish']).as('sso.finish').use(ssoThrottle)
    router.get('login/verify', [controllers.Session, 'challenge']).as('mfa.challenge')
    router
      .post('login/verify', [controllers.Session, 'verify'])
      .as('mfa.verify')
      .use([authThrottle, mfaThrottle])
    router.get('setup', [controllers.Setup, 'create']).as('setup.create')
    router.post('setup', [controllers.Setup, 'store']).as('setup.store').use(authThrottle)
    router.get('invite/:token', [controllers.Invites, 'show']).as('invite.show')
    router
      .post('invite/:token', [controllers.Invites, 'accept'])
      .as('invite.accept')
      .use(authThrottle)
  })
  .use(middleware.guest())

// One-click sign-in from a billing system (M17 part 4). Not guest-only: the
// link signs in its own person even when another session is open.
router
  .get('login/link/:token', [controllers.LoginLinks, 'show'])
  .as('login_link.show')
  .use(appThrottle)
router
  .post('login/link/:token', [controllers.LoginLinks, 'store'])
  .as('login_link.store')
  .use(authThrottle)

// Authenticated app.
router
  .group(() => {
    router.get('/overview', [controllers.Overview, 'index']).as('overview')

    // Operations centre (M3). Approving rules are checked by the engine.
    router.get('/operations', [controllers.Operations, 'index']).as('operations.index')
    router.post('/operations', [controllers.Operations, 'store']).as('operations.store')
    router
      .get('/operations/:id', [controllers.Operations, 'show'])
      .as('operations.show')
      .where('id', router.matchers.uuid())
    router
      .post('/operations/:id/cancel', [controllers.Operations, 'cancel'])
      .as('operations.cancel')
      .where('id', router.matchers.uuid())

    // The engine decides who may approve: admins, or a person for their own connected app.
    router
      .post('/operations/:id/approve', [controllers.Operations, 'approve'])
      .as('operations.approve')
      .where('id', router.matchers.uuid())
    router
      .post('/operations/:id/reject', [controllers.Operations, 'reject'])
      .as('operations.reject')
      .where('id', router.matchers.uuid())

    // Servers (M4): everyone can view; admins add, re-enroll and remove.
    router.get('/servers', [controllers.Servers, 'index']).as('servers.index')
    router
      .get('/servers/:id', [controllers.Servers, 'show'])
      .as('servers.show')
      .where('id', router.matchers.uuid())

    // Domains (M6): changes run as domain.* operations.
    router.get('/domains', [controllers.Domains, 'index']).as('domains.index')

    // Databases and storage (M10): changes run as addon.* operations.
    router.get('/databases', [controllers.Addons, 'index']).as('databases.index')
    router.get('/backups', [controllers.Backups, 'index']).as('backups.index')
    router.get('/secrets', [controllers.Secrets, 'index']).as('secrets.index')
    router
      .get('/security/builds/:id', [controllers.Security, 'build'])
      .as('security.build')
      .where('id', router.matchers.uuid())
    router
      .get('/databases/:id', [controllers.Addons, 'show'])
      .as('databases.show')
      .where('id', router.matchers.uuid())

    // Monitoring (M11): uptime checks and alerts run as monitor.* and alert.* operations.
    router.get('/monitoring', [controllers.Monitoring, 'index']).as('monitoring.index')
    router
      .get('/logs/:kind/:id', [controllers.Monitoring, 'logs'])
      .as('logs.show')
      .where('kind', /^(deployment|addon)$/)
      .where('id', router.matchers.uuid())

    // Projects and builds (M7): changes run as project.* operations.
    router.get('/projects', [controllers.Projects, 'index']).as('projects.index')
    // Template catalogue (M18).
    router.get('/catalogue', [controllers.Catalogue, 'index']).as('catalogue.index')
    // Imports from Vercel and Netlify (M18).
    router.get('/imports', [controllers.Imports, 'index']).as('imports.index')
    router.post('/imports/preview', [controllers.Imports, 'preview']).as('imports.preview')
    router.post('/imports/cpanel', [controllers.Imports, 'cpanelUpload']).as('imports.cpanel')
    router
      .post('/imports/cpanel/fetch', [controllers.Imports, 'cpanelFetch'])
      .as('imports.cpanel.fetch')
    router.post('/imports/cpanel/url', [controllers.Imports, 'cpanelUrl']).as('imports.cpanel.url')
    router
      .get('/imports/cpanel/fetch/:id', [controllers.Imports, 'cpanelFetchStatus'])
      .as('imports.cpanel.fetch.status')
    router.get('/deployments', [controllers.Projects, 'deployments']).as('deployments.index')
    router
      .get('/projects/:id', [controllers.Projects, 'show'])
      .as('projects.show')
      .where('id', router.matchers.uuid())
    router
      .get('/projects/:id/traffic', [controllers.Projects, 'traffic'])
      .as('projects.traffic')
      .where('id', router.matchers.uuid())
    router
      .get('/builds/:id', [controllers.Projects, 'build'])
      .as('builds.show')
      .where('id', router.matchers.uuid())
    router
      .get('/builds/:id/log', [controllers.Projects, 'buildLog'])
      .as('builds.log')
      .where('id', router.matchers.uuid())

    // Settings: available to everyone for their own account.
    router.get('/settings', [controllers.settings.Profile, 'show']).as('settings.profile')
    router
      .put('/settings/profile', [controllers.settings.Profile, 'update'])
      .as('settings.profile.update')
    router
      .put('/settings/password', [controllers.settings.Profile, 'password'])
      .as('settings.password')
      .use(authThrottle)
    router
      .get('/settings/security', [controllers.settings.Security, 'show'])
      .as('settings.security')
    router
      .post('/settings/security/mfa', [controllers.settings.Security, 'start'])
      .as('settings.mfa.start')
    router
      .post('/settings/security/mfa/confirm', [controllers.settings.Security, 'confirm'])
      .as('settings.mfa.confirm')
      .use(authThrottle)
    router
      .post('/settings/security/mfa/recovery', [controllers.settings.Security, 'regenerate'])
      .as('settings.mfa.recovery')
      .use(authThrottle)
    router
      .delete('/settings/security/mfa', [controllers.settings.Security, 'disable'])
      .as('settings.mfa.disable')
      .use(authThrottle)
    router.get('/settings/tokens', [controllers.settings.Tokens, 'index']).as('settings.tokens')
    router
      .post('/settings/tokens', [controllers.settings.Tokens, 'store'])
      .as('settings.tokens.store')
    router
      .delete('/settings/tokens/:id', [controllers.settings.Tokens, 'destroy'])
      .as('settings.tokens.destroy')

    // Apps connected over MCP (ADR 0052).
    router
      .get('/settings/connections', [controllers.settings.Connections, 'index'])
      .as('settings.connections')
    router
      .delete('/settings/connections/:id', [controllers.settings.Connections, 'destroy'])
      .as('settings.connections.destroy')
      .where('id', router.matchers.uuid())
    router.get('/oauth/consent', [controllers.Oauth, 'show']).as('oauth.consent')
    router.post('/oauth/consent', [controllers.Oauth, 'decide']).as('oauth.decide')

    // AI copilot (M13): JSON endpoints behind the assistant drawer.
    router.get('/copilot/state', [controllers.Copilot, 'state']).as('copilot.state')
    router
      .get('/copilot/conversations/:id', [controllers.Copilot, 'show'])
      .as('copilot.show')
      .where('id', router.matchers.uuid())
    router
      .delete('/copilot/conversations/:id', [controllers.Copilot, 'destroy'])
      .as('copilot.destroy')
      .where('id', router.matchers.uuid())
    router.post('/copilot/chat', [controllers.Copilot, 'chat']).as('copilot.chat')
    router
      .post('/copilot/plans/:id/approve', [controllers.Copilot, 'approve'])
      .as('copilot.approve')
      .where('id', router.matchers.uuid())
    router
      .post('/copilot/plans/:id/reject', [controllers.Copilot, 'reject'])
      .as('copilot.reject')
      .where('id', router.matchers.uuid())

    router.get('/settings/team', [controllers.settings.Team, 'index']).as('settings.team')

    // Admin only: team and AI agents.
    router
      .group(() => {
        router
          .post('/settings/team/invites', [controllers.settings.Team, 'invite'])
          .as('settings.team.invite')
        router
          .delete('/settings/team/invites/:id', [controllers.settings.Team, 'revokeInvite'])
          .as('settings.team.invite.revoke')
        router
          .put('/settings/team/:id/role', [controllers.settings.Team, 'updateRole'])
          .as('settings.team.role')
        router
          .post('/settings/team/:id/toggle', [controllers.settings.Team, 'toggleDisabled'])
          .as('settings.team.toggle')

        router.post('/servers', [controllers.Servers, 'store']).as('servers.store')
        router
          .post('/servers/:id/reenroll', [controllers.Servers, 'reenroll'])
          .as('servers.reenroll')
          .where('id', router.matchers.uuid())
        router
          .post('/servers/:id/disable', [controllers.Servers, 'disable'])
          .as('servers.disable')
          .where('id', router.matchers.uuid())
        router
          .delete('/servers/:id', [controllers.Servers, 'destroy'])
          .as('servers.destroy')
          .where('id', router.matchers.uuid())

        router
          .post('/databases/:id/reveal', [controllers.Addons, 'reveal'])
          .as('databases.reveal')
          .where('id', router.matchers.uuid())
        router
          .post('/backups/targets/:id/key', [controllers.Backups, 'revealKey'])
          .as('backups.key')
          .where('id', router.matchers.uuid())

        router.get('/settings/ai', [controllers.Copilot, 'settings']).as('settings.ai')
        router
          .get('/settings/updates', [controllers.settings.Updates, 'show'])
          .as('settings.updates')
        router
          .post('/settings/updates', [controllers.settings.Updates, 'store'])
          .as('settings.updates.store')
        router
          .get('/settings/updates/status', [controllers.settings.Updates, 'status'])
          .as('settings.updates.status')
        router.get('/settings/sso', [controllers.settings.Sso, 'show']).as('settings.sso')

        router.get('/audit', [controllers.Audit, 'index']).as('audit.index')
        router.post('/audit/verify', [controllers.Audit, 'verify']).as('audit.verify')

        router.get('/agents', [controllers.Agents, 'index']).as('agents.index')
        router
          .get('/agents/:id', [controllers.Agents, 'show'])
          .as('agents.show')
          .where('id', router.matchers.number())
        router.get('/approvals', [controllers.Approvals, 'index']).as('approvals.index')
        router.get('/runbooks', [controllers.Runbooks, 'index']).as('runbooks.index')
        router.get('/mcp-tools', [controllers.McpServers, 'index']).as('mcp_servers.index')
        router.get('/plugins', [controllers.Plugins, 'index']).as('plugins.index')
        router.get('/security', [controllers.Security, 'index']).as('security.index')
        // Hosting customers and packages (M17); changes run as operations.
        router.get('/customers', [controllers.Customers, 'index']).as('customers.index')
        router
          .get('/customers/:id', [controllers.Customers, 'show'])
          .as('customers.show')
          .where('id', router.matchers.uuid())
        router
          .post('/customers/:id/invites', [controllers.Customers, 'invite'])
          .as('customers.invite')
          .where('id', router.matchers.uuid())
        // Resellers and white-label (M17 part 3).
        router.get('/resellers', [controllers.Resellers, 'index']).as('resellers.index')
        router
          .get('/resellers/:id', [controllers.Resellers, 'show'])
          .as('resellers.show')
          .where('id', router.matchers.uuid())
        router
          .post('/resellers/:id/invites', [controllers.Resellers, 'invite'])
          .as('resellers.invite')
          .where('id', router.matchers.uuid())
        router.get('/settings/branding', [controllers.Brand, 'settings']).as('settings.branding')
        router.post('/agents', [controllers.Agents, 'store']).as('agents.store')
        router
          .post('/agents/:id/tokens', [controllers.Agents, 'issueToken'])
          .as('agents.tokens.store')
        router
          .delete('/agents/:id/tokens/:tokenId', [controllers.Agents, 'revokeToken'])
          .as('agents.tokens.destroy')
        router
          .post('/agents/:id/toggle', [controllers.Agents, 'toggleDisabled'])
          .as('agents.toggle')
      })
      .use(middleware.role({ min: 'admin' }))

    // Hosting customers' portal (M17): their own projects only.
    router
      .group(() => {
        router.get('/', [controllers.Portal, 'index']).as('portal.index')
        router
          .get('/projects/:id', [controllers.Portal, 'project'])
          .as('portal.projects.show')
          .where('id', router.matchers.uuid())
        router
          .get('/builds/:id/log', [controllers.Portal, 'buildLog'])
          .as('portal.builds.log')
          .where('id', router.matchers.uuid())
        router
          .get('/deployments/:id/logs', [controllers.Portal, 'logs'])
          .as('portal.logs')
          .where('id', router.matchers.uuid())
        router
          .get('/operations/:id', [controllers.Portal, 'operation'])
          .as('portal.operations.show')
          .where('id', router.matchers.uuid())
      })
      .prefix('/portal')

    // A reseller's own area (M17 part 3): its customers, packages, people and brand.
    router
      .group(() => {
        router.get('/', [controllers.ResellerArea, 'index']).as('reseller.index')
        router
          .get('/customers/:id', [controllers.ResellerArea, 'customer'])
          .as('reseller.customers.show')
          .where('id', router.matchers.uuid())
        router
          .post('/customers/:id/invites', [controllers.ResellerArea, 'inviteCustomer'])
          .as('reseller.customers.invite')
          .where('id', router.matchers.uuid())
        // Its customers' projects: the portal's pages, scoped to the reseller.
        router
          .get('/projects/:id', [controllers.Portal, 'project'])
          .as('reseller.projects.show')
          .where('id', router.matchers.uuid())
        router
          .get('/builds/:id/log', [controllers.Portal, 'buildLog'])
          .as('reseller.builds.log')
          .where('id', router.matchers.uuid())
        router
          .get('/deployments/:id/logs', [controllers.Portal, 'logs'])
          .as('reseller.logs')
          .where('id', router.matchers.uuid())
        router.get('/account', [controllers.ResellerArea, 'account']).as('reseller.account')
        router.post('/invites', [controllers.ResellerArea, 'invite']).as('reseller.invite')
        router
          .post('/people/:id/toggle', [controllers.ResellerArea, 'togglePerson'])
          .as('reseller.people.toggle')
          .where('id', router.matchers.number())
        router
          .get('/operations/:id', [controllers.ResellerArea, 'operation'])
          .as('reseller.operations.show')
          .where('id', router.matchers.uuid())
      })
      .prefix('/reseller')

    router.post('logout', [controllers.Session, 'destroy']).as('session.destroy')
  })
  .use([middleware.auth(), middleware.customerGate(), appThrottle])

// REST API (M5 grows this). Bearer tokens only; scopes checked per route,
// and each operation's own scope is checked by the engine.
router
  .group(() => {
    router.get('/me', [controllers.api.Me, 'show']).as('api.me')
    router
      .get('/operations/catalog', [controllers.api.Operations, 'catalog'])
      .as('api.operations.catalog')
    router
      .get('/operations', [controllers.api.Operations, 'index'])
      .as('api.operations.index')
      .use(middleware.scope({ scope: 'operations:read' }))
    router.post('/operations', [controllers.api.Operations, 'store']).as('api.operations.store')
    router
      .group(() => {
        router.get('/servers', [controllers.api.Servers, 'index']).as('api.servers.index')
        router
          .get('/servers/:id', [controllers.api.Servers, 'show'])
          .as('api.servers.show')
          .where('id', router.matchers.uuid())
      })
      .use(middleware.scope({ scope: 'servers:read' }))
    // Read-only views for tools such as the Terraform provider (M18).
    router
      .group(() => {
        router.get('/projects', [controllers.api.Resources, 'projects']).as('api.projects.index')
        router
          .get('/projects/:id', [controllers.api.Resources, 'project'])
          .as('api.projects.show')
          .where('id', router.matchers.uuid())
        router.get('/addons', [controllers.api.Resources, 'addons']).as('api.addons.index')
        router
          .get('/addons/:id', [controllers.api.Resources, 'addon'])
          .as('api.addons.show')
          .where('id', router.matchers.uuid())
      })
      .use(middleware.scope({ scope: 'projects:read' }))
    router
      .get('/domains/:hostname', [controllers.api.Resources, 'domain'])
      .as('api.domains.show')
      .use(middleware.scope({ scope: 'servers:read' }))
    router
      .get('/operations/:id', [controllers.api.Operations, 'show'])
      .as('api.operations.show')
      .where('id', router.matchers.uuid())
    router
      .post('/operations/:id/cancel', [controllers.api.Operations, 'cancel'])
      .as('api.operations.cancel')
      .where('id', router.matchers.uuid())
    // Billing systems (M17 part 4): sign-in links for their clients.
    router
      .post('/billing/login-links', [controllers.api.Billing, 'loginLink'])
      .as('api.billing.login_links')
      .use(middleware.scope({ scope: 'customers:write' }))
  })
  .prefix('/api/v1')
  .use([middleware.auth({ guards: ['api'] }), apiThrottle])

// Server agent API (M4). Agents dial out to these; nothing connects into a server.
router
  .post('/agent/v1/enroll', [controllers.Agent, 'enroll'])
  .as('agent.enroll')
  .use(enrollThrottle)
router
  .group(() => {
    router.post('/heartbeat', [controllers.Agent, 'heartbeat']).as('agent.heartbeat')
    router.post('/mtls', [controllers.Agent, 'mtls']).as('agent.mtls')
    router.get('/jobs', [controllers.Agent, 'jobs']).as('agent.jobs')
    router.post('/traffic', [controllers.Agent, 'traffic']).as('agent.traffic')
    router.post('/wake', [controllers.Agent, 'wake']).as('agent.wake')
    router
      .get('/imports/:id/archive', [controllers.Imports, 'archive'])
      .as('agent.imports.archive')
      .where('id', router.matchers.uuid())
    router
      .post('/jobs/:id', [controllers.Agent, 'result'])
      .as('agent.jobs.result')
      .where('id', router.matchers.uuid())
    router
      .post('/jobs/:id/log', [controllers.Agent, 'log'])
      .as('agent.jobs.log')
      .where('id', router.matchers.uuid())
  })
  .prefix('/agent/v1')
  .use([middleware.agentAuth(), agentThrottle])

// Git push webhooks (M7). Authenticated by the project's webhook secret.
router
  .post('/hooks/git/:id', [controllers.GitHooks, 'push'])
  .as('hooks.git')
  .where('id', router.matchers.uuid())
  .use(hookThrottle)

// Browser sign-in for MCP clients (ADR 0052). GET /oauth/authorize is answered by
// landing_middleware, before the session.
router
  .get('/.well-known/oauth-protected-resource', [controllers.Oauth, 'resourceMetadata'])
  .as('oauth.resource')
router
  .get('/.well-known/oauth-protected-resource/mcp', [controllers.Oauth, 'resourceMetadata'])
  .as('oauth.resource.mcp')
router
  .get('/.well-known/oauth-authorization-server', [controllers.Oauth, 'serverMetadata'])
  .as('oauth.server')
router.post('/oauth/token', [controllers.Oauth, 'token']).as('oauth.token').use(oauthThrottle)

// MCP server (M5) for AI clients. Bearer API tokens or a browser sign-in; same permissions and approvals as the UI.
router.post('/mcp', [controllers.Mcp, 'handle']).as('mcp').use(apiThrottle)
router.get('/mcp', [controllers.Mcp, 'notAllowed']).as('mcp.get')
router.delete('/mcp', [controllers.Mcp, 'notAllowed']).as('mcp.delete')
