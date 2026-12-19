<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref } from 'vue'
import { Head, router } from '@inertiajs/vue3'
import { CrBadge, CrButton, CrCard, CrEmptyState } from '@rootadmin/ui'
import AppLayout from '~/layouts/app_layout.vue'
import UptimeStrip from '~/components/uptime_strip.vue'
import { urlFor } from '~/client'
import { type CatalogEntry, when } from '~/operations'

type Summary = { uptime: number | null; latencyMs: number | null; samples: number }
const props = defineProps<{
  checks: {
    id: string
    name: string
    url: string
    intervalSeconds: number
    status: string
    lastCheckedAt: string | null
    lastChangeAt: string | null
    lastStatusCode: number | null
    lastLatencyMs: number | null
    lastError: string | null
    day: Summary
    week: Summary
    recent: { at: string; ok: boolean; latencyMs: number | null }[]
  }[]
  emailReady: boolean
  channels: {
    id: string
    name: string
    kind: string
    lastSentAt: string | null
    lastError: string | null
    secret: string | null
  }[]
  rules: {
    id: string
    name: string
    event: string
    eventLabel: string
    threshold: number | null
    serverName: string
    channelName: string
  }[]
  events: {
    id: number
    event: string
    state: string
    message: string
    delivered: boolean
    error: string | null
    at: string
  }[]
  eventTypes: { id: string; label: string; threshold: boolean }[]
  servers: { id: string; name: string }[]
  catalog: CatalogEntry[]
}>()

const can = (name: string) => props.catalog.some((c) => c.name === name)
const op = (name: string, input: Record<string, string | number | boolean | undefined>) =>
  router.post(urlFor('operations.store'), { name, input })
const statusTone = { up: 'success', down: 'critical', unknown: undefined } as const
const stateTone = { firing: 'critical', resolved: 'success', test: 'info' } as const

const check = reactive({ name: '', url: '', intervalSeconds: '60' })
function addCheck() {
  op('monitor.check.set', {
    name: check.name.trim(),
    url: check.url.trim(),
    intervalSeconds: Number(check.intervalSeconds) || 60,
  })
}

const channel = reactive({ name: '', kind: 'slack', url: '' })
function addChannel() {
  op('alert.channel.set', {
    name: channel.name.trim(),
    kind: channel.kind,
    url: channel.url.trim(),
  })
}

const rule = reactive({
  name: '',
  event: 'server.offline',
  channelId: '',
  serverId: '',
  threshold: '90',
})
const needsThreshold = computed(
  () => props.eventTypes.find((e) => e.id === rule.event)?.threshold ?? false
)
const serverScoped = computed(
  () => rule.event.startsWith('server.') || rule.event.endsWith('.failed')
)
function addRule() {
  op('alert.rule.set', {
    name: rule.name.trim() || props.eventTypes.find((e) => e.id === rule.event)?.label,
    event: rule.event,
    channelId: rule.channelId || props.channels[0]?.id,
    ...(rule.serverId && serverScoped.value ? { serverId: rule.serverId } : {}),
    ...(needsThreshold.value ? { threshold: Number(rule.threshold) || 90 } : {}),
  })
}
const shownSecret = ref('')

let timer: ReturnType<typeof setInterval> | undefined
onMounted(() => {
  timer = setInterval(() => router.reload({ only: ['checks', 'events'] }), 30_000)
})
onBeforeUnmount(() => clearInterval(timer))
</script>

<template>
  <Head title="Monitoring" />
  <AppLayout title="Monitoring">
    <div class="cr-page-header">
      <div>
        <h1 class="cr-h1">Monitoring</h1>
        <div class="cr-page-header__meta">
          Uptime checks for your sites and alerts to Slack, Discord or any webhook. Server charts
          are on each server's page.
        </div>
      </div>
    </div>

    <div class="ra-ops-grid">
      <div class="cr-stack cr-stack--loose">
        <CrCard title="Uptime checks">
          <div v-if="checks.length" class="cr-table-wrap">
            <table class="cr-table">
              <thead>
                <tr>
                  <th>Check</th>
                  <th>Status</th>
                  <th>Last 24 hours</th>
                  <th class="is-num">Uptime 24h / 7d</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="c in checks" :key="c.id">
                  <td>
                    <span class="cr-text-strong">{{ c.name }}</span>
                    <div class="cr-text-muted ra-wrap-line">{{ c.url }}</div>
                    <div v-if="c.lastError" class="cr-text-muted ra-wrap-line">
                      {{ c.lastError }}
                    </div>
                  </td>
                  <td>
                    <CrBadge :tone="statusTone[c.status as keyof typeof statusTone]" dot>{{
                      c.status
                    }}</CrBadge>
                    <div class="cr-text-muted">since {{ when(c.lastChangeAt) }}</div>
                    <div v-if="c.lastLatencyMs !== null" class="cr-text-muted">
                      {{ c.lastLatencyMs }} ms
                    </div>
                  </td>
                  <td style="min-width: 140px"><UptimeStrip :results="c.recent" /></td>
                  <td class="is-num">
                    {{ c.day.uptime === null ? '—' : `${c.day.uptime}%` }} /
                    {{ c.week.uptime === null ? '—' : `${c.week.uptime}%` }}
                  </td>
                  <td class="is-num">
                    <CrButton
                      v-if="can('monitor.check.remove')"
                      size="sm"
                      variant="plain"
                      @click="op('monitor.check.remove', { checkId: c.id })"
                      >Remove</CrButton
                    >
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
          <div v-else class="cr-card__section">
            <CrEmptyState title="No uptime checks yet" icon="globe">
              Add a URL and RootAdmin will request it every minute.
            </CrEmptyState>
          </div>
        </CrCard>

        <CrCard title="Alert rules">
          <div v-if="rules.length" class="cr-table-wrap">
            <table class="cr-table">
              <thead>
                <tr>
                  <th>Rule</th>
                  <th>When</th>
                  <th>Where</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="r in rules" :key="r.id">
                  <td class="cr-text-strong">{{ r.name }}</td>
                  <td>
                    {{ r.eventLabel
                    }}<span v-if="r.threshold !== null"> (above {{ r.threshold }}%)</span>
                    <div class="cr-text-muted">{{ r.serverName }}</div>
                  </td>
                  <td>{{ r.channelName }}</td>
                  <td class="is-num">
                    <CrButton
                      v-if="can('alert.rule.remove')"
                      size="sm"
                      variant="plain"
                      @click="op('alert.rule.remove', { ruleId: r.id })"
                      >Remove</CrButton
                    >
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
          <div v-else class="cr-card__section">
            <p class="cr-text-secondary" style="margin: 0">
              No rules yet. Add a channel, then a rule such as "Server stops reporting".
            </p>
          </div>
        </CrCard>

        <CrCard title="Recent alerts">
          <div v-if="events.length" class="cr-table-wrap">
            <table class="cr-table">
              <thead>
                <tr>
                  <th>When</th>
                  <th>Alert</th>
                  <th>Delivered</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="e in events" :key="e.id">
                  <td class="cr-text-muted">{{ when(e.at) }}</td>
                  <td>
                    <CrBadge :tone="stateTone[e.state as keyof typeof stateTone]">{{
                      e.state
                    }}</CrBadge>
                    <span class="ra-wrap-line"> {{ e.message }}</span>
                  </td>
                  <td>
                    <CrBadge :tone="e.delivered ? 'success' : 'critical'">{{
                      e.delivered ? 'Yes' : 'No'
                    }}</CrBadge>
                    <div v-if="e.error" class="cr-text-muted ra-wrap-line">{{ e.error }}</div>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
          <div v-else class="cr-card__section">
            <p class="cr-text-secondary" style="margin: 0">No alerts sent yet.</p>
          </div>
        </CrCard>
      </div>

      <div class="cr-stack cr-stack--loose">
        <CrCard v-if="can('monitor.check.set')" title="Add an uptime check">
          <form class="cr-card__section cr-stack" @submit.prevent="addCheck">
            <input
              v-model="check.name"
              class="cr-input"
              placeholder="Name, e.g. Shop homepage"
              aria-label="Check name"
              required
            />
            <input
              v-model="check.url"
              class="cr-input cr-mono"
              placeholder="https://example.com/health"
              aria-label="Check URL"
              required
            />
            <select v-model="check.intervalSeconds" class="cr-select" aria-label="Check every">
              <option value="60">Every minute</option>
              <option value="300">Every 5 minutes</option>
              <option value="900">Every 15 minutes</option>
              <option value="3600">Every hour</option>
            </select>
            <div><CrButton type="submit">Add check</CrButton></div>
          </form>
        </CrCard>

        <CrCard title="Alert channels">
          <div class="cr-card__section cr-stack">
            <p v-if="!channels.length" class="cr-text-secondary" style="margin: 0">None yet.</p>
            <div v-for="c in channels" :key="c.id" class="cr-stack">
              <div>
                <span class="cr-text-strong">{{ c.name }}</span>
                <span class="cr-text-muted"> · {{ c.kind }}</span>
              </div>
              <div>
                <span class="cr-inline">
                  <CrButton
                    v-if="can('alert.channel.test')"
                    size="sm"
                    @click="op('alert.channel.test', { channelId: c.id })"
                    >Test</CrButton
                  >
                  <CrButton
                    v-if="c.secret"
                    size="sm"
                    variant="plain"
                    @click="shownSecret = shownSecret === c.id ? '' : c.id"
                    >Signing key</CrButton
                  >
                  <CrButton
                    v-if="can('alert.channel.remove')"
                    size="sm"
                    variant="plain"
                    @click="op('alert.channel.remove', { channelId: c.id })"
                    >Remove</CrButton
                  >
                </span>
              </div>
              <pre v-if="shownSecret === c.id" class="ra-secret">{{ c.secret }}</pre>
              <div v-if="c.lastError" class="cr-text-muted ra-wrap-line">
                Last error: {{ c.lastError }}
              </div>
            </div>
            <form v-if="can('alert.channel.set')" class="cr-stack" @submit.prevent="addChannel">
              <input
                v-model="channel.name"
                class="cr-input"
                placeholder="Name, e.g. #ops"
                aria-label="Channel name"
                required
              />
              <select v-model="channel.kind" class="cr-select" aria-label="Channel type">
                <option value="slack">Slack</option>
                <option value="discord">Discord</option>
                <option value="webhook">Webhook (signed JSON)</option>
                <option value="email" :disabled="!emailReady">
                  Email{{ emailReady ? '' : ' (set SMTP_HOST and SMTP_FROM first)' }}
                </option>
              </select>
              <input
                v-if="channel.kind === 'email'"
                v-model="channel.url"
                class="cr-input"
                type="email"
                placeholder="ops@example.com (stored encrypted)"
                aria-label="Email address"
                autocomplete="off"
                required
              />
              <input
                v-else
                v-model="channel.url"
                class="cr-input cr-mono"
                type="password"
                placeholder="Webhook URL (stored encrypted)"
                aria-label="Channel URL"
                autocomplete="off"
                required
              />
              <div><CrButton type="submit">Add channel</CrButton></div>
            </form>
          </div>
        </CrCard>

        <CrCard v-if="can('alert.rule.set') && channels.length" title="Add an alert rule">
          <form class="cr-card__section cr-stack" @submit.prevent="addRule">
            <select v-model="rule.event" class="cr-select" aria-label="When">
              <option v-for="e in eventTypes" :key="e.id" :value="e.id">{{ e.label }}</option>
            </select>
            <input
              v-if="needsThreshold"
              v-model="rule.threshold"
              class="cr-input"
              type="number"
              min="1"
              max="100"
              aria-label="Threshold percent"
            />
            <select
              v-if="serverScoped"
              v-model="rule.serverId"
              class="cr-select"
              aria-label="Server"
            >
              <option value="">All servers</option>
              <option v-for="s in servers" :key="s.id" :value="s.id">{{ s.name }}</option>
            </select>
            <select v-model="rule.channelId" class="cr-select" aria-label="Send to">
              <option value="">{{ channels[0].name }}</option>
              <option v-for="c in channels.slice(1)" :key="c.id" :value="c.id">{{ c.name }}</option>
            </select>
            <input
              v-model="rule.name"
              class="cr-input"
              placeholder="Name (optional)"
              aria-label="Rule name"
            />
            <div><CrButton type="submit">Add rule</CrButton></div>
          </form>
        </CrCard>
      </div>
    </div>
  </AppLayout>
</template>
