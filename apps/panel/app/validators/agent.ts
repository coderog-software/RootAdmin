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
    accessLog: vine.boolean().optional(),
    wake: vine.boolean().optional(),
    docker: vine.boolean().optional(),
    dockerInstall: vine.boolean().optional(),
    native: vine.boolean().optional(),
    mail: str(40),
    mailLatest: str(40),
    agentUpdate: vine.boolean().optional(),
    panelHost: vine.boolean().optional(),
  })
  .optional()

const clientCert = vine.string().trim().maxLength(8192)

export const enrollValidator = vine.create({
  code: vine.string().trim().maxLength(100),
  facts,
  /** PEM of the agent's self-signed client certificate (M15 part 6). */
  clientCert: clientCert.clone().optional(),
})

export const mtlsValidator = vine.create({ clientCert })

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

const count = () => vine.number().withoutDecimals().min(0).max(1e9)
const tops = () => vine.record(vine.number().withoutDecimals().min(0).max(1e9)).optional()

export const trafficValidator = vine.create({
  buckets: vine
    .array(
      vine.object({
        host: vine
          .string()
          .maxLength(253)
          .regex(/^[a-zA-Z0-9.-]+$/),
        minute: vine.string().maxLength(40),
        requests: count(),
        s2xx: count(),
        s3xx: count(),
        s4xx: count(),
        s5xx: count(),
        bytes: vine.number().withoutDecimals().min(0).max(1e15),
        totalMs: vine.number().withoutDecimals().min(0).max(1e15),
        maxMs: count(),
        pageviews: count(),
        visitors: count(),
        paths: tops(),
        referrers: tops(),
        samples: vine
          .array(
            vine.object({
              at: vine.string().maxLength(40),
              method: vine.string().maxLength(10),
              path: vine.string().maxLength(300),
              status: vine.number().withoutDecimals().min(100).max(999),
              durationMs: count(),
              bytes: vine.number().withoutDecimals().min(0).max(1e15),
              network: vine.string().maxLength(50).optional(),
              userAgent: vine.string().maxLength(200).optional(),
            })
          )
          .maxLength(60)
          .optional(),
      })
    )
    .maxLength(100),
})

export const wakeValidator = vine.create({
  host: vine.string().trim().toLowerCase().maxLength(253),
})

export const mailPausedValidator = vine.create({
  mailbox: vine.string().uuid(),
  reason: vine.enum(['limit', 'bounces']),
  sent: count(),
  failed: count(),
  at: vine.string().maxLength(40),
})
