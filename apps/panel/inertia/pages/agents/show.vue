<script setup lang="ts">
import { computed, reactive } from 'vue'
import { Head, router } from '@inertiajs/vue3'
import { Link } from '@adonisjs/inertia/vue'
import { CrBadge, CrButton, CrCard, CrEmptyState, CrStat } from '@rootadmin/ui'
import AppLayout from '~/layouts/app_layout.vue'
import OpStatus from '~/components/op_status.vue'
import RiskBadge from '~/components/risk_badge.vue'
import { type Json, type OperationView, viaLabel, when } from '~/operations'
import { urlFor } from '~/client'

type Policy = {
  operations: string[] | null
  autoRunMaxRisk: 'none' | 'low' | 'medium' | 'high'
  dailyLimit: number | null
}
type AuditView = {
  id: number
  at: number
  action: string
  outcome: string
  target: string | null
  via: string
  meta: Record<string, Json> | null
}

const props = defineProps<{
  agent: {
    id: number
    name: string | null
    description: string | null
    role: string
    disabled: boolean
    createdAt: string
  }
  policy: Policy
  reachable: { name: string; title: string; risk: string }[]
  days: number
  stats: { usedToday: number; waiting: number; failed: number; total: number }
  operations: (OperationView & { title: string })[]
  events: AuditView[]
}>()

const LEVELS = [
  { value: 'none', label: 'Nothing: a person approves every request' },
  { value: 'low', label: 'Low risk (e.g. reads, uptime checks)' },
  { value: 'medium', label: 'Medium risk (e.g. deploys, settings)' },
  { value: 'high', label: 'High risk (e.g. deleting, restoring)' },
] as const

const form = reactive({
  limitTo: props.policy.operations !== null,
  operations: new Set(props.policy.operations ?? props.reachable.map((r) => r.name)),
  autoRunMaxRisk: props.policy.autoRunMaxRisk,
  dailyLimit: props.policy.dailyLimit === null ? '' : String(props.policy.dailyLimit),
})

/** Reachable operations grouped by area (the part before the first dot). */
const groups = computed(() => {
  const out = new Map<string, typeof props.reachable>()
  for (const r of props.reachable) {
    const area = r.name.split('.')[0]
    out.set(area, [...(out.get(area) ?? []), r])
  }
  return [...out]
})

function toggle(name: string, on: boolean) {
  if (on) form.operations.add(name)
  else form.operations.delete(name)
}

function save() {
  const limit = form.dailyLimit.trim()
  router.post(urlFor('operations.store'), {
    name: 'agent.policy.set',
    input: {
      agentId: props.agent.id,
      operations: form.limitTo ? [...form.operations] : null,
      autoRunMaxRisk: form.autoRunMaxRisk,
      dailyLimit: limit === '' ? null : Number(limit),
    },
  })
}

/** Operations and other audited actions in one timeline, newest first. */
const timeline = computed(() =>
  [
    ...props.operations.map((op) => ({ kind: 'op' as const, at: Date.parse(op.createdAt), op })),
    ...props.events.map((ev) => ({ kind: 'event' as const, at: ev.at, ev })),
  ].sort((a, b) => b.at - a.at)
)

const reason = (ev: AuditView) =>
  typeof ev.meta?.reason === 'string' ? (ev.meta.reason as string) : null
const hasInput = (op: OperationView) => Object.keys(op.input ?? {}).length > 0
</script>

<template>
  <Head :title="agent.name ?? 'Agent'" />
  <AppLayout :title="agent.name ?? 'Agent'">
    <div class="cr-page-header">
      <div>
        <Link route="agents.index" class="cr-text-sm">← AI agents</Link>
        <h1 class="cr-h1">{{ agent.name }}</h1>
        <div class="cr-page-header__meta cr-inline">
          <CrBadge>{{ agent.role }}</CrBadge>
          <CrBadge :tone="agent.disabled ? 'critical' : 'success'">{{
            agent.disabled ? 'Disabled' : 'Active'
          }}</CrBadge>
          <span v-if="agent.description" class="cr-text-secondary">{{ agent.description }}</span>
        </div>
      </div>
    </div>

    <div class="cr-stack cr-stack--loose">
      <div class="ra-stats">
        <CrStat
          label="Requests in 24 hours"
          :value="
            policy.dailyLimit === null
              ? stats.usedToday
              : `${stats.usedToday} / ${policy.dailyLimit}`
          "
        />
        <CrStat label="Waiting for approval" :value="stats.waiting" />
        <CrStat :label="`Failed (${days} days)`" :value="stats.failed" />
        <CrStat :label="`Operations (${days} days)`" :value="stats.total" />
      </div>

      <div class="ra-ops-grid">
        <CrCard title="Activity">
          <template #actions>
            <nav class="cr-inline" aria-label="Period">
              <Link
                v-for="d in [1, 7, 30]"
                :key="d"
                :href="`${urlFor('agents.show', { id: agent.id })}?days=${d}`"
                preserve-scroll
                :class="[
                  'cr-btn',
                  'cr-btn--sm',
                  d === days ? 'cr-btn--secondary' : 'cr-btn--plain',
                ]"
                >{{ d === 1 ? '24 hours' : `${d} days` }}</Link
              >
            </nav>
          </template>
          <div v-if="!timeline.length" class="cr-card__section">
            <CrEmptyState title="No activity in this period" icon="bot" center
              >Operations and refusals for this agent appear here.</CrEmptyState
            >
          </div>
          <ol v-else class="ra-replay">
            <li
              v-for="item in timeline"
              :key="item.kind + (item.kind === 'op' ? item.op.id : item.ev.id)"
            >
              <template v-if="item.kind === 'op'">
                <div class="ra-replay__head">
                  <Link
                    route="operations.show"
                    :params="{ id: item.op.id }"
                    class="cr-text-strong"
                    >{{ item.op.title }}</Link
                  >
                  <OpStatus :status="item.op.status" />
                  <RiskBadge :risk="item.op.risk" />
                </div>
                <div class="cr-text-muted cr-text-sm">
                  {{ when(item.op.createdAt) }} · via {{ viaLabel[item.op.via] ?? item.op.via }} ·
                  <code class="cr-mono">{{ item.op.name }}</code>
                </div>
                <p v-if="item.op.error" class="cr-field__error" style="margin: 4px 0 0">
                  {{ item.op.error }}
                </p>
                <details
                  v-if="hasInput(item.op) || item.op.result !== null"
                  class="ra-replay__details"
                >
                  <summary class="cr-link cr-text-sm">Input and result</summary>
                  <pre v-if="hasInput(item.op)" class="ra-json">{{
                    JSON.stringify(item.op.input, null, 2)
                  }}</pre>
                  <pre v-if="item.op.result !== null" class="ra-json">{{
                    JSON.stringify(item.op.result, null, 2)
                  }}</pre>
                </details>
              </template>
              <template v-else>
                <div class="ra-replay__head">
                  <span class="cr-text-strong">{{ item.ev.action }}</span>
                  <CrBadge
                    :tone="
                      item.ev.outcome === 'denied' || item.ev.outcome === 'failure'
                        ? 'critical'
                        : undefined
                    "
                    >{{ item.ev.outcome }}</CrBadge
                  >
                </div>
                <div class="cr-text-muted cr-text-sm">
                  {{ when(item.ev.at) }} · via {{ viaLabel[item.ev.via] ?? item.ev.via }}
                  <template v-if="item.ev.target"> · {{ item.ev.target }}</template>
                </div>
                <p
                  v-if="reason(item.ev)"
                  class="cr-text-secondary cr-text-sm"
                  style="margin: 4px 0 0"
                >
                  {{ reason(item.ev) }}
                </p>
              </template>
            </li>
          </ol>
        </CrCard>

        <CrCard title="Policy">
          <form class="cr-card__section cr-stack" @submit.prevent="save">
            <div class="cr-field">
              <label class="cr-field__label" for="auto-run">Runs without approval up to</label>
              <select id="auto-run" v-model="form.autoRunMaxRisk" class="cr-select">
                <option v-for="l in LEVELS" :key="l.value" :value="l.value">{{ l.label }}</option>
              </select>
              <p class="cr-field__help">
                Anything riskier waits in Approvals. Critical operations always need a person.
              </p>
            </div>

            <div class="cr-field">
              <label class="cr-field__label" for="daily-limit">Operations per 24 hours</label>
              <input
                id="daily-limit"
                v-model="form.dailyLimit"
                class="cr-input"
                inputmode="numeric"
                pattern="[0-9]*"
                placeholder="No limit"
              />
              <p class="cr-field__help">
                Requests beyond this are refused until the window moves on.
              </p>
            </div>

            <div class="cr-field">
              <span class="cr-field__label">Allowed actions</span>
              <label class="cr-check">
                <input v-model="form.limitTo" type="radio" :value="false" name="limit-to" />
                <span>Any action its role ({{ agent.role }}) and token scopes allow</span>
              </label>
              <label class="cr-check">
                <input v-model="form.limitTo" type="radio" :value="true" name="limit-to" />
                <span>Only the actions picked below</span>
              </label>
            </div>

            <div v-if="form.limitTo" class="ra-allow-list">
              <p v-if="!reachable.length" class="cr-text-secondary" style="margin: 0">
                Its role cannot request any action.
              </p>
              <fieldset v-for="[area, items] in groups" :key="area" class="ra-allow-group">
                <legend class="cr-text-secondary cr-text-sm">{{ area }}</legend>
                <label v-for="r in items" :key="r.name" class="cr-check ra-allow-item">
                  <input
                    type="checkbox"
                    :checked="form.operations.has(r.name)"
                    @change="toggle(r.name, ($event.target as HTMLInputElement).checked)"
                  />
                  <span class="ra-truncate">{{ r.title }}</span>
                  <RiskBadge :risk="r.risk" />
                </label>
              </fieldset>
            </div>

            <div>
              <CrButton type="submit" variant="primary">Save policy</CrButton>
            </div>
          </form>
        </CrCard>
      </div>
    </div>
  </AppLayout>
</template>
