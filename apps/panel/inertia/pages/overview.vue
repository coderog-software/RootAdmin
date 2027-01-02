<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted } from 'vue'
import { Head, router, usePage } from '@inertiajs/vue3'
import { Link } from '@adonisjs/inertia/vue'
import { CrBadge, CrCard, CrEmptyState, CrStat } from '@rootadmin/ui'
import AppLayout from '~/layouts/app_layout.vue'
import OpStatus from '~/components/op_status.vue'
import { deployToneOf } from '~/builds'
import type { Json } from '~/operations'
import { type ServerView, ago, statusTone, usage } from '~/servers'

const props = defineProps<{
  stats: {
    servers: number
    serversOnline: number
    projects: number
    projectsLive: number
    checks: number
    checksUp: number
    checksDown: number
    deploymentsWeek: number
  }
  attention: {
    tone: 'critical' | 'warning'
    text: string
    detail: string | null
    href: string
  }[]
  moreAttention: number
  servers: {
    id: string
    name: string
    status: ServerView['status']
    metrics: Record<string, Json> | null
  }[]
  deployments: {
    id: string
    number: number
    status: string
    environment: string
    projectId: string
    projectName: string
    createdAt: string
  }[]
  activity: {
    id: string
    title: string
    status: string
    actor: string | null
    createdAt: string
  }[]
  canManage: boolean
}>()

const page = usePage()
const firstName = computed(() => page.props.user?.fullName?.split(' ')[0] ?? 'there')
const pct = (v: number | null) => (v === null ? '—' : `${v}%`)

// Shown until the first project is live.
const steps = computed(() => [
  {
    done: props.stats.servers > 0,
    title: 'Connect a server',
    text: 'Add it under Servers and run the command you get there on it.',
    href: '/servers',
  },
  {
    done: props.stats.projects > 0,
    title: 'Add a project',
    text: 'Connect a Git repository, or pick an app from the catalogue.',
    href: '/projects',
  },
  {
    done: props.stats.projectsLive > 0,
    title: 'Put it live',
    text: 'Build and deploy it from the project’s page.',
    href: '/projects',
  },
])
const settingUp = computed(() => steps.value.some((s) => !s.done))
const summary = computed(() => {
  const n = props.attention.length + props.moreAttention
  if (n) return n === 1 ? '1 thing needs attention.' : `${n} things need attention.`
  return props.stats.servers ? 'No problems found.' : 'Connect a server to get started.'
})

let timer: ReturnType<typeof setInterval> | undefined
onMounted(() => {
  timer = setInterval(() => router.reload(), 30_000)
})
onBeforeUnmount(() => clearInterval(timer))
</script>

<template>
  <Head title="Overview" />
  <AppLayout title="Overview">
    <div class="cr-page-header">
      <div>
        <h1 class="cr-h1">Welcome, {{ firstName }}</h1>
        <div class="cr-page-header__meta">{{ summary }}</div>
      </div>
    </div>

    <div class="cr-stack cr-stack--loose">
      <CrCard v-if="attention.length" title="Needs attention">
        <div class="cr-table-wrap">
          <table class="cr-table">
            <tbody>
              <tr v-for="a in attention" :key="a.text + a.href">
                <td>
                  <CrBadge :tone="a.tone" dot>{{
                    a.tone === 'critical' ? 'Problem' : 'Check'
                  }}</CrBadge>
                </td>
                <td style="width: 100%">
                  <Link :href="a.href" class="cr-link cr-text-strong">{{ a.text }}</Link>
                  <div v-if="a.detail" class="cr-text-muted ra-wrap-line">{{ a.detail }}</div>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
        <template v-if="moreAttention" #footer>
          <span class="cr-text-muted">And {{ moreAttention }} more.</span>
        </template>
      </CrCard>

      <div class="cr-grid cr-grid--4">
        <CrStat label="Servers online" :value="`${stats.serversOnline} of ${stats.servers}`" />
        <CrStat label="Projects live" :value="`${stats.projectsLive} of ${stats.projects}`" />
        <CrStat label="Deployments, last 7 days" :value="stats.deploymentsWeek" />
        <CrStat
          v-if="stats.checks"
          label="Sites up"
          :value="`${stats.checksUp} of ${stats.checks}`"
        >
          <span v-if="stats.checksDown" class="cr-text-muted">{{ stats.checksDown }} down</span>
        </CrStat>
        <CrStat v-else label="Sites up" value="—">
          <Link v-if="page.props.user?.role !== 'viewer'" href="/monitoring" class="cr-link"
            >Add an uptime check</Link
          >
          <span v-else class="cr-text-muted">No uptime checks yet</span>
        </CrStat>
      </div>

      <CrCard v-if="settingUp" title="Get started">
        <div class="cr-table-wrap">
          <table class="cr-table">
            <tbody>
              <tr v-for="(s, i) in steps" :key="s.title">
                <td>
                  <CrBadge :tone="s.done ? 'success' : undefined" :dot="s.done">{{
                    s.done ? 'Done' : `Step ${i + 1}`
                  }}</CrBadge>
                </td>
                <td style="width: 100%">
                  <span v-if="s.done" class="cr-text-secondary">{{ s.title }}</span>
                  <template v-else>
                    <Link :href="s.href" class="cr-link cr-text-strong">{{ s.title }}</Link>
                    <div class="cr-text-muted ra-wrap-line">{{ s.text }}</div>
                  </template>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </CrCard>

      <div class="cr-grid cr-grid--2">
        <CrCard title="Latest deployments">
          <template #actions><Link route="deployments.index" class="cr-link">All</Link></template>
          <div v-if="deployments.length" class="cr-table-wrap">
            <table class="cr-table">
              <tbody>
                <tr v-for="d in deployments" :key="d.id">
                  <td>
                    <Link
                      route="projects.show"
                      :params="{ id: d.projectId }"
                      class="cr-link cr-text-strong"
                      >{{ d.projectName }}</Link
                    >
                    <div class="cr-text-muted">#{{ d.number }} · {{ d.environment }}</div>
                  </td>
                  <td>
                    <CrBadge :tone="deployToneOf(d.status)" dot>{{ d.status }}</CrBadge>
                  </td>
                  <td class="is-num cr-text-secondary">{{ ago(d.createdAt) }}</td>
                </tr>
              </tbody>
            </table>
          </div>
          <div v-else class="cr-card__section">
            <CrEmptyState title="No deployments yet" icon="rocket">
              Releases of your projects show up here.
            </CrEmptyState>
          </div>
        </CrCard>

        <CrCard title="Servers">
          <template #actions><Link route="servers.index" class="cr-link">All</Link></template>
          <div v-if="servers.length" class="cr-table-wrap">
            <table class="cr-table">
              <thead>
                <tr>
                  <th>Name</th>
                  <th>Status</th>
                  <th class="is-num">Memory</th>
                  <th class="is-num">Disk</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="s in servers" :key="s.id">
                  <td>
                    <Link
                      route="servers.show"
                      :params="{ id: s.id }"
                      class="cr-link cr-text-strong"
                      >{{ s.name }}</Link
                    >
                  </td>
                  <td>
                    <CrBadge :tone="statusTone[s.status]" dot>{{ s.status }}</CrBadge>
                  </td>
                  <td class="is-num">{{ pct(usage(s.metrics).mem) }}</td>
                  <td class="is-num">{{ pct(usage(s.metrics).disk) }}</td>
                </tr>
              </tbody>
            </table>
          </div>
          <div v-else class="cr-card__section">
            <CrEmptyState title="No servers yet" icon="server">
              {{ canManage ? 'Add one under Servers.' : 'An admin can add one under Servers.' }}
            </CrEmptyState>
          </div>
        </CrCard>
      </div>

      <CrCard v-if="activity.length" title="Recent activity">
        <template #actions><Link route="operations.index" class="cr-link">All</Link></template>
        <div class="cr-table-wrap">
          <table class="cr-table">
            <tbody>
              <tr v-for="o in activity" :key="o.id">
                <td style="width: 100%">
                  <Link route="operations.show" :params="{ id: o.id }" class="cr-link">{{
                    o.title
                  }}</Link>
                  <div v-if="o.actor" class="cr-text-muted">{{ o.actor }}</div>
                </td>
                <td><OpStatus :status="o.status" /></td>
                <td class="is-num cr-text-secondary">{{ ago(o.createdAt) }}</td>
              </tr>
            </tbody>
          </table>
        </div>
      </CrCard>
    </div>
  </AppLayout>
</template>
