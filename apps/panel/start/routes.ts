/*
|--------------------------------------------------------------------------
| Routes
|--------------------------------------------------------------------------
*/
import { middleware } from '#start/kernel'
import { controllers } from '#generated/controllers'
import router from '@adonisjs/core/services/router'
import { authThrottle, appThrottle, apiThrottle } from '#start/limiter'
import { sections, type SectionKey } from '#app/navigation'

router.get('/', ({ response }) => response.redirect().toRoute('overview'))

// Unauthenticated: sign-in, second factor, one-time owner setup, invites.
router
  .group(() => {
    router.get('login', [controllers.Session, 'create']).as('session.create')
    router.post('login', [controllers.Session, 'store']).as('session.store').use(authThrottle)
    router.get('login/verify', [controllers.Session, 'challenge']).as('mfa.challenge')
    router.post('login/verify', [controllers.Session, 'verify']).as('mfa.verify').use(authThrottle)
    router.get('setup', [controllers.Setup, 'create']).as('setup.create')
    router.post('setup', [controllers.Setup, 'store']).as('setup.store').use(authThrottle)
    router.get('invite/:token', [controllers.Invites, 'show']).as('invite.show')
    router
      .post('invite/:token', [controllers.Invites, 'accept'])
      .as('invite.accept')
      .use(authThrottle)
  })
  .use(middleware.guest())

// Authenticated app.
router
  .group(() => {
    router.on('/overview').renderInertia('overview', {}).as('overview')

    for (const key of Object.keys(sections) as SectionKey[]) {
      router
        .get(`/${key}`, ({ inertia }) =>
          inertia.render('section', { section: key, ...sections[key] })
        )
        .as(`section.${key}`)
    }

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

        router.get('/agents', [controllers.Agents, 'index']).as('agents.index')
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

    router.post('logout', [controllers.Session, 'destroy']).as('session.destroy')
  })
  .use([middleware.auth(), appThrottle])

// REST API (M5 grows this). Bearer tokens only; scopes checked per route.
router
  .group(() => {
    router.get('/me', [controllers.api.Me, 'show']).as('api.me')
  })
  .prefix('/api/v1')
  .use([middleware.auth({ guards: ['api'] }), apiThrottle])
