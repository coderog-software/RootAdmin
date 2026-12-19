/** Shapes and helpers shared by the database pages (M10). */
export type AddonView = {
  id: string
  name: string
  slug: string
  kind: string
  kindLabel: string
  version: string
  host: string
  port: number
  username: string | null
  database: string | null
  memoryMb: number | null
  status: string
  lastError: string | null
  operationId: string | null
  serverId: string
  serverName: string
  variables: string[]
  createdAt: string
}

const tones = { running: 'success', creating: 'attention', failed: 'critical' } as const

export function addonTone(status: string) {
  return tones[status as keyof typeof tones]
}
