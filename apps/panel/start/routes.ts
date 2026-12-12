/*
|--------------------------------------------------------------------------
| Routes
|--------------------------------------------------------------------------
*/
import { middleware } from '#start/kernel'
import { controllers } from '#generated/controllers'
import router from '@adonisjs/core/services/router'
import { authThrottle, appThrottle } from '#start/limiter'
import { sections, type SectionKey } from '#app/navigation'

router.get('/', ({ response }) => response.redirect().toRoute('overview'))

// Unauthenticated: sign-in and one-time owner setup.
router
  .group(() => {
    router.get('login', [controllers.Session, 'create']).as('session.create')
    router.post('login', [controllers.Session, 'store']).as('session.store').use(authThrottle)
    router.get('setup', [controllers.Setup, 'create']).as('setup.create')
    router.post('setup', [controllers.Setup, 'store']).as('setup.store').use(authThrottle)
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

    router.post('logout', [controllers.Session, 'destroy']).as('session.destroy')
  })
  .use([middleware.auth(), appThrottle])
