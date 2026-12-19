import Reseller from '#models/reseller'
import { panelBrand, panelLogo } from '#services/brand'
import type { HttpContext } from '@adonisjs/core/http'

/**
 * White-label logos (M17 part 3), public so the sign-in page can show them.
 * The type is fixed to the one checked on upload and the browser is told not
 * to guess, so a logo can never be read as a page or script.
 */
export default class BrandController {
  #send(ctx: HttpContext, type: string, base64: string) {
    ctx.response.header('Content-Type', type)
    ctx.response.header('X-Content-Type-Options', 'nosniff')
    ctx.response.header('Content-Security-Policy', "default-src 'none'")
    ctx.response.header('Cache-Control', 'public, max-age=86400')
    return ctx.response.send(Buffer.from(base64, 'base64'))
  }

  async panelLogo(ctx: HttpContext) {
    const logo = await panelLogo()
    if (!logo) return ctx.response.notFound()
    return this.#send(ctx, logo.type, logo.base64)
  }

  async resellerLogo(ctx: HttpContext) {
    const reseller = await Reseller.find(ctx.params.id)
    if (!reseller?.brandLogo || !reseller.brandLogoType) return ctx.response.notFound()
    return this.#send(ctx, reseller.brandLogoType, reseller.brandLogo)
  }

  /** Settings > Branding: the provider's brand (admins). */
  async settings(ctx: HttpContext) {
    const brand = await panelBrand()
    return ctx.inertia.render('settings/branding', {
      brandForm: {
        brandName: brand.name,
        brandColor: brand.color,
        supportEmail: brand.supportEmail,
        supportUrl: brand.supportUrl,
        logoUrl: brand.logoVersion ? `/brand/logo?v=${brand.logoVersion}` : null,
      },
    })
  }
}
