import { DateTime } from 'luxon'
import hash from '@adonisjs/core/services/hash'
import MfaService from '#services/mfa_service'
import { generateSecret, otpauthUri, verifyTotp } from '#services/totp'
import { mfaCodeValidator } from '#validators/user'
import vine from '@vinejs/vine'
import type { HttpContext } from '@adonisjs/core/http'
import { audit } from '#services/audit_log'

const SETUP_KEY = 'mfa_setup_secret'
const disableValidator = vine.create({
  password: vine.string().maxLength(128),
  code: vine.string().trim().maxLength(20),
})

export default class SecurityController {
  async show(ctx: HttpContext) {
    const { inertia, auth, session } = ctx
    const user = auth.getUserOrFail()
    const pending: string | undefined = user.mfaEnabled ? undefined : session.get(SETUP_KEY)
    return inertia.render('settings/security', {
      mfaEnabled: user.mfaEnabled,
      recoveryCodesLeft: user.mfaEnabled ? JSON.parse(user.mfaRecoveryCodes ?? '[]').length : 0,
      setup: pending ? { secret: pending, uri: otpauthUri(pending, user.email) } : null,
    })
  }

  /** Step 1: create a secret and keep it in the (encrypted) session until confirmed. */
  async start(ctx: HttpContext) {
    const { auth, session, response } = ctx
    if (auth.getUserOrFail().mfaEnabled) return response.redirect().back()
    session.put(SETUP_KEY, generateSecret())
    return response.redirect().back()
  }

  /** Step 2: the user proves their app works, then 2FA is switched on. */
  async confirm(ctx: HttpContext) {
    const { auth, request, session, response } = ctx
    const user = auth.getUserOrFail()
    const secret: string | undefined = session.get(SETUP_KEY)
    const { code } = await request.validateUsing(mfaCodeValidator)
    const step = secret ? verifyTotp(secret, code) : null
    if (!secret || step === null) {
      session.flashInputErrors({
        code: 'That code did not match. Check the time on your phone and try again.',
      })
      return response.redirect().back()
    }
    const { codes, stored } = await MfaService.makeRecoveryCodes()
    user.mfaSecret = MfaService.encryptSecret(secret)
    user.mfaEnabledAt = DateTime.now()
    user.mfaLastStep = step
    user.mfaRecoveryCodes = stored
    await user.save()
    session.forget(SETUP_KEY)
    await audit(ctx, 'account.mfa_enabled')
    session.flash('recoveryCodes', codes)
    session.flash('success', 'Two-factor sign-in is on')
    return response.redirect().back()
  }

  async regenerate(ctx: HttpContext) {
    const { auth, request, session, response } = ctx
    const user = auth.getUserOrFail()
    const { code } = await request.validateUsing(mfaCodeValidator)
    if (!(await MfaService.verify(user, code))) {
      session.flashInputErrors({ code: 'That code is not valid' })
      return response.redirect().back()
    }
    const { codes, stored } = await MfaService.makeRecoveryCodes()
    user.mfaRecoveryCodes = stored
    await user.save()
    await audit(ctx, 'account.mfa_recovery_regenerated')
    session.flash('recoveryCodes', codes)
    return response.redirect().back()
  }

  /** Turning 2FA off needs both the password and a current code. */
  async disable(ctx: HttpContext) {
    const { auth, request, session, response } = ctx
    const user = auth.getUserOrFail()
    const { password, code } = await request.validateUsing(disableValidator)
    const ok = (await hash.verify(user.password, password)) && (await MfaService.verify(user, code))
    if (!ok) {
      await audit(ctx, 'account.mfa_disabled', { outcome: 'failure' })
      session.flashInputErrors({ code: 'Password or code is not valid' })
      return response.redirect().back()
    }
    user.mfaSecret = null
    user.mfaEnabledAt = null
    user.mfaLastStep = null
    user.mfaRecoveryCodes = null
    await user.save()
    await audit(ctx, 'account.mfa_disabled')
    session.flash('success', 'Two-factor sign-in is off')
    return response.redirect().back()
  }
}
