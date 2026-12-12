import vine from '@vinejs/vine'

const email = () => vine.string().trim().toLowerCase().email().maxLength(254)

/** Owner account created on first run. Long passphrases are encouraged. */
export const setupValidator = vine.create({
  fullName: vine.string().trim().minLength(1).maxLength(120),
  email: email(),
  password: vine.string().minLength(12).maxLength(128).confirmed(),
})

export const loginValidator = vine.create({
  email: email(),
  password: vine.string().maxLength(128),
})
