import type { HttpContext } from '@adonisjs/core/http'
import type { NextFn } from '@adonisjs/core/types/http'

/** Pages other sites send people to, and where each one continues. */
const LANDINGS: Record<string, string> = {
  '/login/sso/callback': '/login/sso/finish',
  '/oauth/authorize': '/oauth/consent',
}

/**
 * The session cookie is SameSite=Strict, so the browser leaves it out when
 * another site sends someone here: a sign-in under way would look unknown, and
 * answering with a new session would throw the old one away. So this answers
 * before the session is touched, with a page of ours that moves on. That step
 * starts here, so the cookie is sent. A redirect would not do: the browser
 * still counts it as coming from the other site.
 */
export default class LandingMiddleware {
  async handle({ request, response }: HttpContext, next: NextFn) {
    const path = request.url()
    if (!Object.hasOwn(LANDINGS, path) || !['GET', 'HEAD'].includes(request.method())) {
      return next()
    }
    // Rebuilt from parsed values, so nothing in the query can leave the attribute.
    const query = new URLSearchParams(request.parsedUrl.query ?? '').toString()
    const target = `${LANDINGS[path]}?${query}`.replaceAll('&', '&amp;').replaceAll('"', '&quot;')
    response.header('Content-Type', 'text/html; charset=utf-8')
    response.header('Cache-Control', 'no-store')
    response.header('Referrer-Policy', 'no-referrer')
    response.header('X-Content-Type-Options', 'nosniff')
    response.header(
      'Content-Security-Policy',
      "default-src 'none'; frame-ancestors 'none'; base-uri 'none'"
    )
    return response.send(
      `<!doctype html><html lang="en"><meta charset="utf-8"><title>Signing in</title>` +
        `<meta http-equiv="refresh" content="0;url=${target}">` +
        `<p><a href="${target}">Continue</a></p></html>`
    )
  }
}
