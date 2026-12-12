import vine from '@vinejs/vine'

export const serverValidator = vine.create({
  name: vine
    .string()
    .trim()
    .minLength(1)
    .maxLength(80)
    .regex(/^[\w .-]+$/),
})
