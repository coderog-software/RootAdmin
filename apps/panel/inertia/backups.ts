/** Shapes the backup pages receive (M12). Mirrors app/controllers/backups_controller.ts. */
export type BackupView = {
  id: string
  addonId: string | null
  addonName: string
  addonKind: string
  targetId: string
  targetName: string
  status: string
  trigger: string
  sizeBytes: number | null
  error: string | null
  operationId: string | null
  createdAt: string
  finishedAt: string | null
}

export type TargetView = {
  id: string
  name: string
  kind: string
  where: string
  lastTestedAt: string | null
  lastError: string | null
}

export type ScheduleView = {
  id: string
  addonId: string | null
  addonName: string
  targetId: string
  targetName: string
  schedule: string
  keep: number
  enabled: boolean
  nextRunAt: string | null
  lastRunAt: string | null
  lastOperationId: string | null
}

export const backupTone = (status: string) =>
  (({ succeeded: 'success', failed: 'critical', running: 'info' }) as const)[
    status as 'succeeded' | 'failed' | 'running'
  ]

export function bytes(n: number | null) {
  if (n === null) return '—'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let i = 0
  let v = n
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024
    i++
  }
  return `${i ? v.toFixed(1) : v} ${units[i]}`
}

/** Common schedules, shown as choices; any 5-field cron is accepted. */
export const SCHEDULES = [
  { value: '0 3 * * *', label: 'Daily at 03:00 UTC' },
  { value: '0 */6 * * *', label: 'Every 6 hours' },
  { value: '0 * * * *', label: 'Hourly' },
  { value: '0 3 * * 0', label: 'Weekly, Sunday 03:00 UTC' },
]
