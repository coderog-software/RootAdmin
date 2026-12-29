<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted } from 'vue'
import { Head, router, usePage } from '@inertiajs/vue3'
import { Link } from '@adonisjs/inertia/vue'
import { CrBadge, CrBanner, CrCard, CrEmptyState } from '@rootadmin/ui'
import AppLayout from '~/layouts/app_layout.vue'
import OneTimeSecret from '~/components/one_time_secret.vue'
import RunOperation from '~/components/run_operation.vue'
import MetricChart from '~/components/metric_chart.vue'
import { type CatalogEntry, when } from '~/operations'
import { type ServerView, ago, duration, statusTone, usage } from '~/servers'

const props = defineProps<{
  server: ServerView
  jobs: {
    id: string
    kind: string
    status: string
    operationId: string | null
    error: string | null
    createdAt: string
    finishedAt: string | null
  }[]
  catalog: CatalogEntry[]
  canManage: boolean
  appUrl: string
  panelVersion: string | null
  range: number
  history: {
    at: string
    cpu: number | null
    load1: number | null
    memPct: number | null
    diskPct: number | null
  }[]
  containers: { name: string; cpuPercent: number; memMb: number; memPercent: number }[]
}>()

const series = (field: 'cpu' | 'memPct' | 'diskPct') =>
  props.history.map((h) => ({ at: h.at, value: h[field] }))
const ranges = [
  { hours: 1, label: '1 hour' },
  { hours: 24, label: '24 hours' },
  { hours: 168, label: '7 days' },
]

const page = usePage()
const dockerOp = computed(() => props.catalog.find((o) => o.name === 'server.docker.install'))
const agentUpdateOp = computed(() => props.catalog.find((o) => o.name === 'server.agent.update'))
const s = computed(() => props.server)
const u = computed(() => usage(s.value.metrics))
// The installer of this panel's own version sets the agent up and connects it.
// A development panel has no release to point at.
const enrollCommand = computed(() => {
  const code = page.flash.enrollCode
  if (!code) return null
  const v = props.panelVersion
  return v
    ? `curl -fsSL https://github.com/coderog-software/RootAdmin/releases/download/v${v}/install.sh | sudo sh -s -- --version ${v} --join ${props.appUrl} --code ${code}`
    : `sudo rootadmin-agent enroll --url ${props.appUrl} --code ${code}`
})
const enrollNote = computed(() =>
  props.panelVersion
    ? 'For Debian 12/13 and Ubuntu 22.04/24.04/26.04. It installs the agent and Caddy, and needs ports 80 and 443 free. Add --agent-only to watch a server without hosting sites on it. The code works once and expires in 24 hours.'
    : 'Install the agent binary first. The code works once and expires in 24 hours.'
)
const jobTone = {
  succeeded: 'success',
  failed: 'critical',
  expired: 'warning',
  sent: 'info',
} as const

// Keep status and metrics fresh while the page is open.
let timer: ReturnType<typeof setInterval> | undefined
onMounted(() => {
  timer = setInterval(
    () => router.reload({ only: ['server', 'jobs', 'history', 'containers'] }),
    10_000
  )
})
onBeforeUnmount(() => clearInterval(timer))
</script>

<template>
  <Head :title="s.name" />
  <AppLayout title="Servers">
    <div class="cr-page-header">
      <div>
        <Link route="servers.index" class="cr-link">← Servers</Link>
        <h1 class="cr-h1">{{ s.name }}</h1>
        <div class="cr-page-header__meta cr-inline">
          <CrBadge :tone="statusTone[s.status]" dot>{{ s.status }}</CrBadge>
          <span v-if="s.hostname" class="cr-mono">{{ s.hostname }}</span>
          <span class="cr-text-muted">Last seen {{ ago(s.lastSeenAt) }}</span>
        </div>
      </div>
      <div v-if="canManage" class="cr-inline">
        <Link
          route="servers.reenroll"
          :params="{ id: s.id }"
          method="post"
          as="button"
          class="cr-btn"
          >{{ s.status === 'pending' ? 'New enroll code' : 'Re-enroll' }}</Link
        >
        <Link
          v-if="s.status !== 'disabled' && s.status !== 'pending'"
          route="servers.disable"
          :params="{ id: s.id }"
          method="post"
          as="button"
          class="cr-btn cr-btn--critical"
          >Disconnect</Link
        >
        <Link
          v-else
          route="servers.destroy"
          :params="{ id: s.id }"
          method="delete"
          as="button"
          class="cr-btn cr-btn--plain"
          >Remove</Link
        >
      </div>
    </div>

    <div class="cr-stack cr-stack--loose">
      <OneTimeSecret
        v-if="enrollCommand"
        title="Run this on the server to connect it"
        :note="enrollNote"
        :value="enrollCommand"
      />
      <CrBanner v-else-if="s.status === 'pending'" tone="info" title="Waiting for the agent">
        This server has not enrolled yet. Its code expires {{ when(s.enrollExpiresAt) }}. Lost the
        command? Create a new enroll code.
      </CrBanner>
      <CrBanner v-if="s.status === 'offline'" tone="critical" title="Agent offline">
        No heartbeat since {{ when(s.lastSeenAt) }}. Check that rootadmin-agent is running.
      </CrBanner>

      <div class="ra-ops-grid">
        <div class="cr-stack cr-stack--loose">
          <div class="ra-stats">
            <CrCard
              ><div class="cr-card__section">
                <div class="cr-text-muted">Load (1 min)</div>
                <div class="ra-stat">{{ u.load ?? '—' }}</div>
              </div></CrCard
            >
            <CrCard
              ><div class="cr-card__section">
                <div class="cr-text-muted">Memory used</div>
                <div class="ra-stat">{{ u.mem === null ? '—' : `${u.mem}%` }}</div>
              </div></CrCard
            >
            <CrCard
              ><div class="cr-card__section">
                <div class="cr-text-muted">Disk used</div>
                <div class="ra-stat">{{ u.disk === null ? '—' : `${u.disk}%` }}</div>
              </div></CrCard
            >
            <CrCard
              ><div class="cr-card__section">
                <div class="cr-text-muted">Uptime</div>
                <div class="ra-stat">{{ duration(u.uptimeSeconds) }}</div>
              </div></CrCard
            >
          </div>

          <CrCard title="History">
            <template #actions>
              <span class="cr-inline" role="group" aria-label="Time range">
                <Link
                  v-for="r in ranges"
                  :key="r.hours"
                  route="servers.show"
                  :params="{ id: s.id }"
                  :qs="{ hours: r.hours }"
                  preserve-scroll
                  :class="[
                    'cr-btn',
                    'cr-btn--sm',
                    r.hours === range ? 'cr-btn--primary' : 'cr-btn--plain',
                  ]"
                  v-bind="r.hours === range ? { 'aria-current': 'true' } : {}"
                  >{{ r.label }}</Link
                >
              </span>
            </template>
            <div class="cr-card__section ra-charts">
              <MetricChart title="CPU" :points="series('cpu')" :max="100" />
              <MetricChart title="Memory" :points="series('memPct')" :max="100" />
              <MetricChart title="Disk" :points="series('diskPct')" :max="100" />
            </div>
          </CrCard>

          <CrCard v-if="containers.length" title="Containers">
            <div class="cr-table-wrap">
              <table class="cr-table">
                <thead>
                  <tr>
                    <th>Container</th>
                    <th class="is-num">CPU</th>
                    <th class="is-num">Memory</th>
                  </tr>
                </thead>
                <tbody>
                  <tr v-for="c in containers" :key="c.name">
                    <td class="cr-mono">{{ c.name }}</td>
                    <td class="is-num">{{ c.cpuPercent }}%</td>
                    <td class="is-num">{{ c.memMb }} MB ({{ c.memPercent }}%)</td>
                  </tr>
                </tbody>
              </table>
            </div>
          </CrCard>

          <CrCard title="Recent jobs">
            <div v-if="jobs.length" class="cr-table-wrap">
              <table class="cr-table">
                <thead>
                  <tr>
                    <th>Job</th>
                    <th>Status</th>
                    <th>Queued</th>
                    <th></th>
                  </tr>
                </thead>
                <tbody>
                  <tr v-for="j in jobs" :key="j.id">
                    <td>
                      <code class="cr-mono">{{ j.kind }}</code>
                      <div v-if="j.error" class="cr-text-muted ra-wrap-line">{{ j.error }}</div>
                    </td>
                    <td>
                      <CrBadge :tone="jobTone[j.status as keyof typeof jobTone]">{{
                        j.status
                      }}</CrBadge>
                    </td>
                    <td class="cr-text-secondary">{{ when(j.createdAt) }}</td>
                    <td class="is-num">
                      <Link
                        v-if="j.operationId"
                        route="operations.show"
                        :params="{ id: j.operationId }"
                        class="cr-link"
                        >Operation</Link
                      >
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
            <div v-else class="cr-card__section">
              <CrEmptyState title="No jobs yet" icon="terminal"
                >Run an action to send a job to this server.</CrEmptyState
              >
            </div>
          </CrCard>
        </div>

        <div class="cr-stack cr-stack--loose">
          <CrCard v-if="!s.docker && s.status === 'online' && canManage && dockerOp" title="Docker">
            <div class="cr-card__section cr-stack">
              <p class="cr-text-secondary">
                Docker is off on this server, which keeps it light.
                <template v-if="s.native"
                  >Static sites and Node apps build and run natively; container apps, databases and
                  Dockerfile projects need Docker.</template
                ><template v-else>Builds, container apps and databases need it.</template>
                <template v-if="!s.dockerInstall"
                  >To install it from here, set <code>"docker": {"manage": true}</code> in the
                  agent's config.</template
                >
              </p>
              <RunOperation
                v-if="s.dockerInstall"
                :catalog="[dockerOp]"
                :servers="[{ id: s.id, name: s.name }]"
                :initial="{ name: 'server.docker.install', input: { serverId: s.id } }"
              />
            </div>
          </CrCard>
          <CrCard v-if="s.agentBehind && canManage" title="Agent update">
            <div class="cr-card__section cr-stack">
              <p class="cr-text-secondary" style="margin: 0">
                This agent runs {{ s.agentVersion }} and the panel runs {{ panelVersion }}.
                <template v-if="s.panelHost"
                  >It is updated together with the panel, in Settings, Updates.</template
                ><template v-else-if="s.agentUpdate"
                  >It moves to the panel's version on its own when automatic agent updates are on,
                  or now if you ask.</template
                ><template v-else
                  >It cannot update itself yet: replace
                  <code>/usr/local/bin/rootadmin-agent</code> once by hand and run it as a systemd
                  service. After that it keeps up on its own.</template
                >
              </p>
              <RunOperation
                v-if="agentUpdateOp && s.agentUpdate && !s.panelHost && s.status === 'online'"
                :catalog="[agentUpdateOp]"
                :servers="[{ id: s.id, name: s.name }]"
                :initial="{ name: 'server.agent.update', input: { serverId: s.id } }"
              />
            </div>
          </CrCard>
          <CrCard v-if="catalog.length && s.status === 'online'" title="Actions">
            <div class="cr-card__section">
              <RunOperation
                :catalog="catalog"
                :servers="[{ id: s.id, name: s.name }]"
                :initial="{ name: 'server.ping', input: { serverId: s.id } }"
              />
            </div>
          </CrCard>
          <CrCard title="System">
            <div class="cr-card__section">
              <div class="cr-kv">
                <span class="cr-kv__key">OS</span><span>{{ s.os ?? '—' }}</span>
              </div>
              <div class="cr-kv">
                <span class="cr-kv__key">Kernel</span><span>{{ s.kernel ?? '—' }}</span>
              </div>
              <div class="cr-kv">
                <span class="cr-kv__key">Architecture</span><span>{{ s.arch ?? '—' }}</span>
              </div>
              <div class="cr-kv">
                <span class="cr-kv__key">Agent</span
                ><span class="cr-inline"
                  >{{ s.agentVersion ?? '—' }}
                  <CrBadge v-if="s.agentBehind" tone="warning">Behind the panel</CrBadge></span
                >
              </div>
              <div class="cr-kv">
                <span class="cr-kv__key">Connection</span
                ><span
                  ><CrBadge :tone="s.mtls ? 'success' : 'warning'">{{
                    s.mtls ? 'Mutual TLS' : 'Token only'
                  }}</CrBadge></span
                >
              </div>
              <div class="cr-kv">
                <span class="cr-kv__key">Docker</span
                ><span
                  ><CrBadge :tone="s.docker ? 'success' : undefined">{{
                    s.docker ? 'On' : 'Off'
                  }}</CrBadge></span
                >
              </div>
              <div class="cr-kv">
                <span class="cr-kv__key">Native projects</span
                ><span
                  ><CrBadge :tone="s.native ? 'success' : undefined">{{
                    s.native ? 'On' : 'Off'
                  }}</CrBadge></span
                >
              </div>
              <div class="cr-kv">
                <span class="cr-kv__key">Connects from</span
                ><span class="cr-mono">{{ s.remoteIp ?? '—' }}</span>
              </div>
              <div class="cr-kv">
                <span class="cr-kv__key">Enrolled</span
                ><span>{{ s.enrolledAt ? when(s.enrolledAt) : 'Not yet' }}</span>
              </div>
            </div>
          </CrCard>
        </div>
      </div>
    </div>
  </AppLayout>
</template>
