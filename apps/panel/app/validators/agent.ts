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
      cpuPercent: vine.number().min(0).max(100).optional(),
      containers: vine
        .array(
          vine.object({
            name: vine.string().regex(/^ra-[a-z0-9][a-z0-9-]{0,62}$/),
            cpuPercent: vine.number().min(0).max(100000),
            memMb: vine.number().min(0).max(1e9),
            memPercent: vine.number().min(0).max(100000),
          })
        )
        .maxLength(200)
        .optional(),
    })
    .optional(),
})

export const jobResultValidator = vine.create({
  ok: vine.boolean(),
  output: vine.any().optional(),
  error: vine.string().maxLength(1000).optional(),
})
