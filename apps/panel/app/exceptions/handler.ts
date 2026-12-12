import app from '@adonisjs/core/services/app'
import { errors } from '@adonisjs/limiter'
import { OperationError } from '#app/operations/errors'
import { type HttpContext, ExceptionHandler } from '@adonisjs/core/http'
import type { StatusPageRange, StatusPageRenderer } from '@adonisjs/core/types/http'

export default class HttpExceptionHandler extends ExceptionHandler {
  /**
   * In debug mode, the exception handler will display verbose errors
   * with pretty printed stack traces.
   */
  protected debug = !app.inProduction

  /**
   * Status pages are used to display a custom HTML pages for certain error
   * codes. You might want to enable them in production only, but feel
   * free to enable them in development as well.
   */
  protected renderStatusPages = app.inProduction

  /**
   * Status pages is a collection of error code range and a callback
   * to return the HTML contents to send as a response.
   */
  protected statusPages: Record<StatusPageRange, StatusPageRenderer> = {
    '404': (_, { inertia }) => inertia.render('errors/not_found', {}),
    '500..599': (_, { inertia }) => inertia.render('errors/server_error', {}),
  }

  /**
   * The method is used for handling errors and returning
   * response to the client
   */
  async handle(error: unknown, ctx: HttpContext) {
    // Rate-limited form posts from the UI: show a toast instead of a raw error page.
    if (
      error instanceof errors.E_TOO_MANY_REQUESTS &&
      ctx.request.header('x-inertia') &&
      ctx.request.method() !== 'GET'
    ) {
      const seconds = error.response.availableIn
      const minutes = Math.max(1, Math.ceil(seconds / 60))
      ctx.session.flash(
        'error',
        `Too many attempts. Try again in ${minutes} minute${minutes > 1 ? 's' : ''}.`
      )
      return ctx.response.redirect().back()
    }
    // Refused operations: JSON for API clients, a toast for the UI.
    if (error instanceof OperationError) {
      if (!ctx.request.url().startsWith('/api/')) {
        ctx.session.flash('error', error.message)
        return ctx.response.redirect().back()
      }
      return ctx.response.status(error.status).send({ error: error.message, code: error.code })
    }
    return super.handle(error, ctx)
  }

  /**
   * The method is used to report error to the logging service or
   * the a third party error monitoring service.
   *
   * @note You should not attempt to send a response from this method.
   */
  async report(error: unknown, ctx: HttpContext) {
    return super.report(error, ctx)
  }
}
