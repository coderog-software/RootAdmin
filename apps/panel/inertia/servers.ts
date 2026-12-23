import type { Json } from '~/operations'

export type ServerView = {
  id: string
  name: string
  status: 'pending' | 'online' | 'offline' | 'disabled'
  hostname: string | null
  os: string | null
  arch: string | null
  kernel: string | null
  agentVersion: string | null
  remoteIp: string | null
  mtls: boolean
  docker: boolean
  dockerInstall: boolean
  native: boolean
  agentUpdate: boolean
  panelHost: boolean
  agentBehind: boolean
  meshIp: string | null
  meshEndpoint: string | null
  metrics: Record<string, Json> | null
  lastSeenAt: string | null
  enrolledAt: string | null
  enrollExpiresAt: string | null
  createdAt: string
}

export const statusTone = {
  online: 'success',
  offline: 'critical',
  pending: 'attention',
  disabled: undefined,
} as const

const n = (v: Json | undefined) => (typeof v === 'number' ? v : null)

/** Memory and disk use as whole percentages, or null when unknown. */
export function usage(m: Record<string, Json> | null) {
  const memTotal = n(m?.memTotalMb)
  const memFree = n(m?.memAvailableMb)
  const diskTotal = n(m?.diskTotalGb)
  const diskFree = n(m?.diskFreeGb)
  const load = Array.isArray(m?.load) ? (m.load as number[]) : null
  return {
    mem: memTotal && memFree !== null ? Math.round((1 - memFree / memTotal) * 100) : null,
    disk: diskTotal && diskFree !== null ? Math.round((1 - diskFree / diskTotal) * 100) : null,
    load: load?.length ? load[0] : null,
    uptimeSeconds: n(m?.uptimeSeconds),
  }
}

export function ago(iso: string | null) {
  if (!iso) return 'Never'
  const s = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 1000))
  if (s < 60) return `${s}s ago`
  if (s < 3600) return `${Math.round(s / 60)}m ago`
  if (s < 86400) return `${Math.round(s / 3600)}h ago`
  return `${Math.round(s / 86400)}d ago`
}

export function duration(seconds: number | null) {
  if (seconds === null) return '—'
  const d = Math.floor(seconds / 86400)
  const h = Math.floor((seconds % 86400) / 3600)
  const m = Math.floor((seconds % 3600) / 60)
  return d ? `${d}d ${h}h` : h ? `${h}h ${m}m` : `${m}m`
}
