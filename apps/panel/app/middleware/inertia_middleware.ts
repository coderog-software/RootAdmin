import type { HttpContext } from '@adonisjs/core/http'
import type { NextFn } from '@adonisjs/core/types/http'
import UserTransformer from '#transformers/user_transformer'
import { maintenanceMode } from '#services/settings'
import Operation from '#models/operation'
import { brandFor } from '#services/brand'
import { availableUpdate } from '#services/updates'

async function awaitingApproval() {
  const row = await Operation.query()
    .where('status', 'awaiting_approval')
    .count('* as total')
    .first()
  return Number(row?.$extras.total ?? 0)
}

async function newVersion() {
  const update = await availableUpdate()
  return update?.version ?? null
}
import BaseInertiaMiddleware from '@adonisjs/inertia/inertia_middleware'

export default class InertiaMiddleware extends BaseInertiaMiddleware {
  async share(ctx: HttpContext) {
    /**
     * The share method is called everytime an Inertia page is rendered. In
     * certain cases, a page may get rendered before the session middleware
     * or the auth middleware are executed. For example: During a 404 request.
     *
     * In that case, we must always assume that HttpContext is not fully hydrated
     * with all the properties
     */
    const { auth, request } = ctx as Partial<HttpContext>

    const raw = request?.plainCookie('ra_theme', { defaultValue: 'light', encoded: false })
    const theme: 'light' | 'dark' = raw === 'dark' ? 'dark' : 'light'

    /**
     * Data shared with all Inertia pages. Make sure you are using
     * transformers for rich data-types like Models.
     */
    return {
      errors: ctx.inertia.always(this.getValidationErrors(ctx)),
      user: ctx.inertia.always(auth?.user ? UserTransformer.transform(auth.user) : undefined),
      preferences: ctx.inertia.always({ theme }),
      // White-label (M17 part 3): the provider's brand, or the person's reseller's.
      brand: ctx.inertia.always(
        await brandFor(
          ctx.brandOwner ?? {
            customerId: auth?.user?.customerId,
            resellerId: auth?.user?.resellerId,
          }
        )
      ),
      // Cached in memory; set by the system.maintenance.set operation.
      maintenance: ctx.inertia.always(auth?.user ? { ...(await maintenanceMode()) } : null),
      // Requests waiting for an admin, for the sidebar's Approvals count.
      approvals: ctx.inertia.always(
        auth?.user && ['owner', 'admin'].includes(auth.user.role) ? await awaitingApproval() : null
      ),
      // The newer RootAdmin version to install, for admins' notice.
      update: ctx.inertia.always(
        auth?.user && ['owner', 'admin'].includes(auth.user.role) ? await newVersion() : null
      ),
    }
  }

  flash(ctx: HttpContext) {
    /**
     * Flash messages travel in the dedicated `flash` field of the page
     * object instead of props, and the client strips them from history
     * state so they never reappear when navigating back.
     */
    const { session } = ctx as Partial<HttpContext>

    const success: string | undefined = session?.flashMessages.get('success')
    const error: string | undefined = session?.flashMessages.get('error')

    // One-time secrets shown once after creation, never stored in page props.
    const newToken: string | undefined = session?.flashMessages.get('newToken')
    const recoveryCodes: string[] | undefined = session?.flashMessages.get('recoveryCodes')
    const inviteLink: string | undefined = session?.flashMessages.get('inviteLink')
    const enrollCode: string | undefined = session?.flashMessages.get('enrollCode')
    // Add-on connection variables, shown to an admin who asked for them (M10).
    const connection: Record<string, string> | undefined = session?.flashMessages.get('connection')

    // A backup target's encryption key, shown to an admin who asked for it (M12).
    const backupKey: string | undefined = session?.flashMessages.get('backupKey')
    return {
      success,
      error,
      newToken,
      recoveryCodes,
      inviteLink,
      enrollCode,
      connection,
      backupKey,
    }
  }

  async handle(ctx: HttpContext, next: NextFn) {
    await this.init(ctx)

    const output = await next()
    this.dispose(ctx)

    return output
  }
}

declare module '@adonisjs/inertia/types' {
  type MiddlewareSharedProps = InferSharedProps<InertiaMiddleware>
  export interface SharedProps extends MiddlewareSharedProps {}
}

declare module '@adonisjs/core/http' {
  interface HttpContext {
    /** Whose brand a signed-out page shows, e.g. the reseller that sent an invite (M17). */
    brandOwner?: { customerId?: string | null; resellerId?: string | null }
  }
}
