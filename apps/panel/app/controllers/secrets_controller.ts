import Project from '#models/project'
import { listSecrets } from '#app/operations/secrets'
import { vaultKey } from '#services/vault'
import env from '#start/env'
import type { HttpContext } from '@adonisjs/core/http'

/** The secrets vault (M15 part 3). Everyone sees names; admins change them. Never values. */
export default class SecretsController {
  async index(ctx: HttpContext) {
    const projects = await Project.query().select('id', 'name').orderBy('name')
    return ctx.inertia.render('secrets/index', {
      secrets: await listSecrets(null),
      projects: projects.map((p) => ({ id: p.id, name: p.name })),
      canEdit: ctx.auth.getUserOrFail().can('admin'),
      vault: {
        keyId: vaultKey().id,
        ownKey: !!env.get('VAULT_KEY'),
      },
    })
  }
}
