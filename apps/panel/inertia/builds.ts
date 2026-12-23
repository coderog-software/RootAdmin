/** Shapes the project and build pages receive (M7). */
export type BuildView = {
  id: string
  number: number
  status: string
  trigger: string
  branch: string
  commitSha: string | null
  commitMessage: string | null
  framework: string | null
  image: string | null
  error: string | null
  operationId: string | null
  startedAt: string | null
  finishedAt: string | null
  createdAt: string
}

export type ProjectView = {
  id: string
  name: string
  slug: string
  /** A catalogue app (M18): no repository; it runs an allow-listed image. */
  app: string | null
  repoUrl: string
  branch: string
  rootDir: string
  serverId: string
  serverName: string
  privateRepo: boolean
  productionDomain: string | null
  previewDomain: string | null
  containerPort: number | null
  autoDeploy: boolean
  healthPath: string | null
  runtime: 'auto' | 'native' | 'docker' | 'compose'
  /** compose runtime: the file ('' for compose.yaml) and the web service. */
  composeFile: string | null
  composeService: string | null
  memoryMb: number | null
  cpus: number | null
  replicas: number
  nodes: string[]
  sleepAfterMinutes: number | null
  createdAt: string
}

export type ProcessView = { id: number; name: string; command: string }

export type CronJobView = {
  id: number
  name: string
  schedule: string
  command: string
  enabled: boolean
  timeoutSeconds: number
  lastRunAt: string | null
  lastStatus: string | null
  lastOperationId: string | null
  nextRunAt: string | null
}

export type DeploymentView = {
  id: string
  number: number
  environment: string
  branch: string
  status: string
  buildId: string
  buildNumber: number | null
  hostname: string | null
  url: string | null
  port: number
  replicas: number
  sleeping: boolean
  error: string | null
  operationId: string | null
  createdAt: string
}

export const deployTone = {
  active: 'success',
  deploying: 'attention',
  failed: 'critical',
  superseded: undefined,
  stopped: undefined,
} as const

export const deployToneOf = (status: string) => deployTone[status as keyof typeof deployTone]

export const buildTone = {
  succeeded: 'success',
  failed: 'critical',
  running: 'attention',
  queued: 'info',
} as const

export const toneOf = (status: string) => buildTone[status as keyof typeof buildTone]

export const shortSha = (sha: string | null) => (sha ? sha.slice(0, 7) : '—')

export function duration(b: BuildView) {
  if (!b.startedAt) return ''
  const end = b.finishedAt ? new Date(b.finishedAt).getTime() : Date.now()
  const s = Math.max(0, Math.round((end - new Date(b.startedAt).getTime()) / 1000))
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`
}
