<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted } from 'vue'
import { Head, router } from '@inertiajs/vue3'
import { Link } from '@adonisjs/inertia/vue'
import { CrBadge, CrCard, CrEmptyState, CrStat } from '@rootadmin/ui'
import AppLayout from '~/layouts/app_layout.vue'
import MetricChart from '~/components/metric_chart.vue'
import { ago } from '~/servers'

type Request = {
  at: string
  host: string
  method: string
  path: string
  status: number
  durationMs: number
  network: string | null
  userAgent: string | null
}
type Top = { value: string; count: number }

const props = defineProps<{
  project: { id: string; name: string }
  hosts: string[]
  range: number
  traffic: {
    stepMinutes: number
    series: {
      at: string
      requests: number
      errors: number
      pageviews: number
      visitors: number
      avgMs: number | null
    }[]
    totals: {
      requests: number
      s2xx: number
      s3xx: number
      s4xx: number
      s5xx: number
      bytes: number
      avgMs: number | null
      maxMs: number
      pageviews: number
      visitors: number
    }
    pages: Top[]
    referrers: Top[]
    errors: Request[]
    recent: Request[]
  }
}>()

const ranges = [
  { hours: 1, label: '1 hour' },
  { hours: 24, label: '24 hours' },
  { hours: 168, label: '7 days' },
  { hours: 720, label: '30 days' },
]
const t = computed(() => props.traffic.totals)
const series = (field: 'requests' | 'errors' | 'pageviews' | 'visitors' | 'avgMs') =>
  props.traffic.series.map((s) => ({ at: s.at, value: s[field] }))
const charts = computed(() => [
  {
    field: 'requests' as const,
    title: 'Requests',
    unit: '',
    summary: `${num(t.value.requests)} total`,
  },
  {
    field: 'errors' as const,
    title: 'Server errors (5xx)',
    unit: '',
    summary: `${num(t.value.s5xx)} total`,
  },
  {
    field: 'pageviews' as const,
    title: 'Page views',
    unit: '',
    summary: `${num(t.value.pageviews)} total`,
  },
  {
    field: 'visitors' as const,
    title: 'Visitors',
    unit: '',
    summary: `${num(t.value.visitors)} total`,
  },
  {
    field: 'avgMs' as const,
    title: 'Avg response',
    unit: ' ms',
    summary: `${ms(t.value.avgMs)} average`,
  },
])
const gap = computed(() => props.traffic.stepMinutes * 2)
const num = (n: number) => n.toLocaleString()
const ms = (v: number | null) => (v === null ? '—' : v < 1 ? '<1 ms' : `${num(v)} ms`)
function bytes(n: number) {
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let i = 0
  while (n >= 1024 && i < units.length - 1) {
    n /= 1024
    i++
  }
  return `${i ? n.toFixed(1) : n} ${units[i]}`
}
const share = (n: number) => (t.value.requests ? Math.round((n / t.value.requests) * 1000) / 10 : 0)
const classes = computed(() => [
  { label: '2xx success', count: t.value.s2xx, tone: 'success' as const },
  { label: '3xx redirect', count: t.value.s3xx, tone: 'info' as const },
  { label: '4xx client error', count: t.value.s4xx, tone: 'warning' as const },
  { label: '5xx server error', count: t.value.s5xx, tone: 'critical' as const },
])
const statusTone = (s: number) =>
  s >= 500 ? 'critical' : s >= 400 ? 'warning' : s >= 300 ? 'info' : 'success'
const topMax = (list: Top[]) => Math.max(1, ...list.map((x) => x.count))

let timer: ReturnType<typeof setInterval> | undefined
onMounted(() => {
  timer = setInterval(() => router.reload({ only: ['traffic'] }), 30_000)
})
onBeforeUnmount(() => clearInterval(timer))
</script>

<template>
  <Head :title="`Traffic · ${project.name}`" />
  <AppLayout :title="project.name">
    <div class="cr-page-header">
      <div>
        <Link route="projects.show" :params="{ id: project.id }" class="cr-link"
          >← {{ project.name }}</Link
        >
        <h1 class="cr-h1">Traffic</h1>
        <div class="cr-page-header__meta ra-wrap-line">
          Requests through the edge to {{ hosts.length ? hosts.join(', ') : 'this project' }}. No
          cookies, no IP addresses and no query strings are kept.
        </div>
      </div>
      <span class="cr-inline" role="group" aria-label="Time range">
        <Link
          v-for="r in ranges"
          :key="r.hours"
          route="projects.traffic"
          :params="{ id: project.id }"
          :qs="{ hours: r.hours }"
          preserve-scroll
          :class="['cr-btn', 'cr-btn--sm', r.hours === range ? 'cr-btn--primary' : 'cr-btn--plain']"
          v-bind="r.hours === range ? { 'aria-current': 'true' } : {}"
          >{{ r.label }}</Link
        >
      </span>
    </div>

    <div class="ra-stats ra-gap">
      <CrStat label="Requests" :value="num(t.requests)">{{ bytes(t.bytes) }} served</CrStat>
      <CrStat label="Page views" :value="num(t.pageviews)">Browsers only, bots left out</CrStat>
      <CrStat label="Visitors" :value="num(t.visitors)">Unique per day, added up</CrStat>
      <CrStat label="Avg response" :value="ms(t.avgMs)">Slowest {{ num(t.maxMs) }} ms</CrStat>
    </div>

    <CrCard title="Over time" class="ra-gap">
      <div class="cr-card__section ra-charts">
        <MetricChart
          v-for="c in charts"
          :key="c.field"
          :title="c.title"
          :points="series(c.field)"
          :unit="c.unit"
          :summary="c.summary"
          :gap-minutes="gap"
        />
      </div>
    </CrCard>

    <div class="ra-grid3 ra-gap">
      <CrCard title="Responses">
        <div class="cr-table-wrap">
          <table class="cr-table">
            <thead>
              <tr>
                <th>Status</th>
                <th class="is-num">Requests</th>
                <th class="is-num">Share</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="c in classes" :key="c.label">
                <td>
                  <CrBadge :tone="c.tone" dot>{{ c.label }}</CrBadge>
                </td>
                <td class="is-num">{{ num(c.count) }}</td>
                <td class="is-num">{{ share(c.count) }}%</td>
              </tr>
            </tbody>
          </table>
        </div>
      </CrCard>

      <CrCard title="Top pages">
        <div v-if="traffic.pages.length" class="cr-card__section">
          <ul class="ra-tops">
            <li v-for="p in traffic.pages" :key="p.value">
              <span class="ra-tops__label cr-mono">{{ p.value }}</span>
              <span class="ra-tops__count">{{ num(p.count) }}</span>
              <span
                class="ra-tops__bar"
                :style="{ width: `${(p.count / topMax(traffic.pages)) * 100}%` }"
              />
            </li>
          </ul>
        </div>
        <CrEmptyState v-else title="No page views yet" />
      </CrCard>

      <CrCard title="Top referrers">
        <div v-if="traffic.referrers.length" class="cr-card__section">
          <ul class="ra-tops">
            <li v-for="r in traffic.referrers" :key="r.value">
              <span class="ra-tops__label">{{ r.value }}</span>
              <span class="ra-tops__count">{{ num(r.count) }}</span>
              <span
                class="ra-tops__bar"
                :style="{ width: `${(r.count / topMax(traffic.referrers)) * 100}%` }"
              />
            </li>
          </ul>
        </div>
        <CrEmptyState v-else title="No referrers yet"
          >Visits from other sites show here.</CrEmptyState
        >
      </CrCard>
    </div>

    <CrCard
      v-for="list in [
        { key: 'errors', title: 'Recent errors', rows: traffic.errors },
        { key: 'recent', title: 'Sampled requests', rows: traffic.recent },
      ]"
      :key="list.key"
      :title="list.title"
      class="ra-gap"
    >
      <div v-if="list.rows.length" class="cr-table-wrap">
        <table class="cr-table">
          <thead>
            <tr>
              <th>When</th>
              <th>Request</th>
              <th>Status</th>
              <th class="is-num">Time</th>
              <th>Network</th>
              <th>Client</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="(r, i) in list.rows" :key="`${r.at}-${i}`">
              <td :title="r.at">{{ ago(r.at) }}</td>
              <td class="ra-wrap">
                <span class="cr-mono">{{ r.method }} {{ r.path }}</span>
                <div class="cr-text-muted">{{ r.host }}</div>
              </td>
              <td>
                <CrBadge :tone="statusTone(r.status)">{{ r.status }}</CrBadge>
              </td>
              <td class="is-num">{{ num(r.durationMs) }} ms</td>
              <td class="cr-mono">{{ r.network ?? '—' }}</td>
              <td class="ra-wrap cr-text-muted">{{ r.userAgent ?? '—' }}</td>
            </tr>
          </tbody>
        </table>
      </div>
      <CrEmptyState
        v-else
        :title="list.key === 'errors' ? 'No errors in this period' : 'No requests yet'"
        ><template v-if="list.key === 'recent'"
          >Requests show here about a minute after they reach the edge.</template
        ></CrEmptyState
      >
    </CrCard>
  </AppLayout>
</template>
