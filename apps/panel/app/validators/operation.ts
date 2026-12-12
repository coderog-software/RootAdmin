import vine from '@vinejs/vine'

/** Envelope only; each operation validates its own input. */
export const operationRequestValidator = vine.create({
  name: vine.string().trim().maxLength(100),
  input: vine.object({}).allowUnknownProperties().optional(),
})

export const decisionValidator = vine.create({
  note: vine.string().trim().maxLength(280).optional(),
})

export const idempotencyKey = (raw: string | undefined | null) =>
  raw && /^[\w.:-]{8,128}$/.test(raw) ? raw : null
