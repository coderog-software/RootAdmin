import vine from '@vinejs/vine'
import { LEVELS } from '#services/oauth'

export const oauthDecisionValidator = vine.create({
  id: vine.string().uuid(),
  decision: vine.enum(['allow', 'cancel'] as const),
  level: vine.enum(LEVELS).optional(),
})
