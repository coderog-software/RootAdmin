<script setup lang="ts">
import { computed, ref } from 'vue'
import { Head, router } from '@inertiajs/vue3'
import { Link } from '@adonisjs/inertia/vue'
import { CrBadge, CrBanner, CrButton, CrCard, CrEmptyState } from '@rootadmin/ui'
import AppLayout from '~/layouts/app_layout.vue'
import VulnCounts from '~/components/vuln_counts.vue'
import { when } from '~/operations'
import { urlFor } from '~/client'

type Severity = 'critical' | 'high' | 'medium' | 'low' | 'unknown'
type Finding = {
  id: string
  aliases: string[]
  summary: string | null
  severity: Severity
  score: number | null
  ecosystem: string
  name: string
  version: string
  fixed: string[]
  layer: 'app' | 'os'
}
type Scan = {
  scannedAt: string
  packages: number
  lockfiles: string[]
  os: string
  note: string | null
  counts: Record<Severity, number>
  findings: Finding[]
  unchecked: number
}

const props = defineProps<{
  project: { id: string; name: string }
  build: {
    id: string
    number: number
    commit: string | null
    finishedAt: string | null
    hasInventory: boolean
    appPackages: number
    osPackages: number
  }
  scan: Scan | null
}>()

const tone = {
  critical: 'critical',
  high: 'warning',
  medium: 'info',
  low: undefined,
  unknown: undefined,
} as const
const label = (s: Severity) => (s === 'unknown' ? 'unrated' : s)

const filter = ref<'all' | 'app' | 'os' | 'fixable'>('all')
const shown = computed(() =>
  (props.scan?.findings ?? []).filter((f) =>
    filter.value === 'all'
      ? true
      : filter.value === 'fixable'
        ? f.fixed.length > 0
        : f.layer === filter.value
  )
)

const check = () =>
  router.post(urlFor('operations.store'), {
    name: 'project.scan',
    input: { projectId: props.project.id, buildId: props.build.id },
  })
const advisoryUrl = (id: string) => `https://osv.dev/vulnerability/${encodeURIComponent(id)}`
</script>

<template>
  <Head :title="`Vulnerabilities: ${project.name} #${build.number}`" />
  <AppLayout title="Vulnerabilities">
    <div class="cr-page-header">
      <div>
        <h1 class="cr-h1">{{ project.name }}: build #{{ build.number }}</h1>
        <div class="cr-page-header__meta ra-wrap-line">
          <Link route="projects.show" :params="{ id: project.id }">Project</Link>
          <template v-if="build.commit">
            · commit <code class="cr-mono">{{ build.commit }}</code></template
          >
          · {{ build.appPackages }} app packages · {{ build.osPackages }} OS packages
          <template v-if="scan?.os"> ({{ scan.os }})</template>
          <template v-if="scan"> · checked {{ when(scan.scannedAt) }}</template>
        </div>
      </div>
      <div class="cr-page-header__actions">
        <CrButton v-if="build.hasInventory" variant="primary" @click="check">Check again</CrButton>
      </div>
    </div>

    <CrCard v-if="!scan">
      <div class="cr-card__section">
        <CrEmptyState title="Not checked yet" icon="shield" center>{{
          build.hasInventory
            ? 'Check it to see known vulnerabilities in its packages.'
            : 'This build has no package list. Build the project again.'
        }}</CrEmptyState>
      </div>
    </CrCard>

    <div v-else class="cr-stack cr-stack--loose">
      <CrCard>
        <div class="cr-card__section cr-stack">
          <VulnCounts :counts="scan.counts" />
          <div class="cr-text-secondary cr-text-sm ra-wrap-line">
            Lockfiles:
            <template v-if="scan.lockfiles.length">
              <code v-for="f in scan.lockfiles" :key="f" class="cr-mono ra-step-op">{{ f }}</code>
            </template>
            <template v-else>none found</template>
          </div>
          <CrBanner v-if="scan.note" tone="info">{{ scan.note }}</CrBanner>
          <CrBanner v-if="scan.unchecked" tone="warning"
            >{{ scan.unchecked }} more advisories were found but not looked up, so they show as
            unrated. Update the packages above first, then check again.</CrBanner
          >
        </div>
      </CrCard>

      <CrCard v-if="scan.findings.length" title="Findings">
        <template #actions>
          <select v-model="filter" class="cr-select" aria-label="Show">
            <option value="all">All</option>
            <option value="fixable">With a fix</option>
            <option value="app">App packages</option>
            <option value="os">OS packages</option>
          </select>
        </template>
        <div class="cr-table-wrap">
          <table class="cr-table">
            <thead>
              <tr>
                <th>Severity</th>
                <th>Package</th>
                <th>Fixed in</th>
                <th>Advisory</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="f in shown" :key="f.id + f.ecosystem + f.name + f.version">
                <td>
                  <CrBadge :tone="tone[f.severity]">{{ label(f.severity) }}</CrBadge>
                  <div v-if="f.score !== null" class="cr-text-muted cr-text-sm">
                    CVSS {{ f.score }}
                  </div>
                </td>
                <td>
                  <code class="cr-mono cr-text-strong">{{ f.name }}</code>
                  <div class="cr-text-muted cr-text-sm">
                    {{ f.version }} · {{ f.layer === 'os' ? 'OS' : f.ecosystem }}
                  </div>
                </td>
                <td class="cr-mono cr-text-sm">
                  {{ f.fixed.length ? f.fixed.join(', ') : 'no fix yet' }}
                </td>
                <td>
                  <a :href="advisoryUrl(f.id)" target="_blank" rel="noopener noreferrer">{{
                    f.id
                  }}</a>
                  <span v-if="f.aliases.length" class="cr-text-muted cr-text-sm">
                    ({{ f.aliases.slice(0, 2).join(', ') }})</span
                  >
                  <div v-if="f.summary" class="cr-text-secondary cr-text-sm ra-vuln-summary">
                    {{ f.summary }}
                  </div>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </CrCard>
    </div>
  </AppLayout>
</template>
