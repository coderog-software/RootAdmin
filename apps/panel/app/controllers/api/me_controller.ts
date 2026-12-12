import type { HttpContext } from '@adonisjs/core/http'

/** GET /api/v1/me: who this token belongs to and what it may do. */
export default class MeController {
  async show({ auth }: HttpContext) {
    const user = auth.use('api').getUserOrFail()
    return {
      id: user.id,
      name: user.fullName,
      kind: user.kind,
      role: user.role,
      scopes: user.currentAccessToken.abilities,
      tokenExpiresAt: user.currentAccessToken.expiresAt?.toISOString() ?? null,
    }
  }
}
