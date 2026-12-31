import type { HttpContext } from '@adonisjs/core/http'
import type { NextFn } from '@adonisjs/core/types/http'

/**
 * GET /oauth/authorize is opened from another site, and the session cookie is
 * SameSite=Strict, so the browser leaves it out: a signed-in person would look
 * signed out, and answering with a new session would sign them out for real.
 * So this answers before the session is touched, with a page of ours that
 * moves on to /oauth/consent. That step starts here, so the cookie is sent.
 */
export default class OauthLandingMiddleware {
  async handle({ request, response }: HttpContext, next: NextFn) {
    if (request.url() !== '/oauth/authorize' || !['GET', 'HEAD'].includes(request.method())) {
      return next()
    }
    // Rebuilt from parsed values, so nothing in the query can leave the attribute.
    const query = new URLSearchParams(request.parsedUrl.query ?? '').toString()
    const target = `/oauth/consent?${query}`.replaceAll('&', '&amp;').replaceAll('"', '&quot;')
    response.header('Content-Type', 'text/html; charset=utf-8')
    response.header('Cache-Control', 'no-store')
    response.header('Referrer-Policy', 'no-referrer')
    response.header('X-Content-Type-Options', 'nosniff')
    response.header(
      'Content-Security-Policy',
      "default-src 'none'; frame-ancestors 'none'; base-uri 'none'"
    )
    return response.send(
      `<!doctype html><meta charset="utf-8"><title>RootAdmin</title>` +
        `<meta http-equiv="refresh" content="0;url=${target}">` +
        `<p><a href="${target}">Continue to RootAdmin</a></p>`
    )
  }
}
