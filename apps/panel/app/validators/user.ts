import vine from '@vinejs/vine'
import { assignableRoles, roles, scopeNames } from '#app/access'

const email = () => vine.string().trim().toLowerCase().email().maxLength(254)
const newPassword = () => vine.string().minLength(12).maxLength(128).confirmed()

/** Owner account created on first run. Long passphrases are encouraged. */
export const setupValidator = vine.create({
  fullName: vine.string().trim().minLength(1).maxLength(120),
  email: email(),
  password: newPassword(),
})

export const loginValidator = vine.create({
  email: email(),
  password: vine.string().maxLength(128),
})

export const mfaCodeValidator = vine.create({
  code: vine.string().trim().maxLength(20),
})

export const profileValidator = vine.create({
  fullName: vine.string().trim().minLength(1).maxLength(120),
})

export const passwordChangeValidator = vine.create({
  currentPassword: vine.string().maxLength(128),
  password: newPassword(),
})

export const inviteValidator = vine.create({
  email: email(),
  role: vine.enum(roles),
})

export const acceptInviteValidator = vine.create({
  fullName: vine.string().trim().minLength(1).maxLength(120),
  password: newPassword(),
})

export const roleChangeValidator = vine.create({
  role: vine.enum(roles),
})

export const tokenValidator = vine.create({
  name: vine.string().trim().minLength(1).maxLength(60),
  scopes: vine.array(vine.enum(scopeNames)).minLength(1).distinct(),
  expiresInDays: vine.number().in([7, 30, 90, 365]),
})

export const agentValidator = vine.create({
  name: vine.string().trim().minLength(1).maxLength(60),
  description: vine.string().trim().maxLength(280).optional(),
  role: vine.enum(['member', 'viewer'] as const),
})

export { assignableRoles }
