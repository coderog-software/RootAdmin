import vine from '@vinejs/vine'

const str = (n: number) => vine.string().trim().maxLength(n).optional()
const num = () => vine.number().min(0).max(1e12).optional()

const facts = vine
  .object({
    hostname: str(255),
    os: str(120),
    arch: str(32),
    kernel: str(120),
    agentVersion: str(40),
    cpus: num(),
    memoryMb: num(),
  })
  .optional()

export const enrollValidator = vine.create({
  code: vine.string().trim().maxLength(100),
  facts,
})

export const heartbeatValidator = vine.create({
  facts,
  metrics: vine
    .object({
      load: vine.array(vine.number().min(0).max(10000)).maxLength(3).optional(),
      memTotalMb: num(),
      memAvailableMb: num(),
      diskTotalGb: num(),
      diskFreeGb: num(),
      uptimeSeconds: num(),
    })
    .optional(),
})

export const jobResultValidator = vine.create({
  ok: vine.boolean(),
  output: vine.any().optional(),
  error: vine.string().maxLength(1000).optional(),
})
