/** Shapes the hosting customer pages receive (M17). Mirrors app/operations/customers.ts. */
export type Usage = {
  projects: number
  copies: number
  previews: number
  addons: number
  memoryMb: number
  cpus: number
}
export type Limit = { key: keyof Usage; column: string; label: string }
export type PackageView = {
  packageId: string
  name: string
  copyMemoryMb: number
  copyCpus: number
  [column: string]: string | number | null
}
export type CustomerView = {
  id: string
  name: string
  email: string | null
  externalRef: string | null
  notes: string | null
  status: string
  suspendedAt: string | null
  suspendReason: string | null
  packageId: string
  package: string
  usage: Usage
  overLimits: string[]
}

export const limitOf = (pkg: PackageView | undefined, l: Limit) => {
  const v = pkg?.[l.column]
  return v === null || v === undefined ? null : Number(v)
}

/** "3 of 5", or just "3" with no limit. */
export const usedOf = (used: number, max: number | null) =>
  max === null ? `${used}` : `${used} of ${max}`
