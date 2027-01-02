<script setup lang="ts">
import { computed, reactive, ref } from 'vue'
import { Head, router } from '@inertiajs/vue3'
import { Link } from '@adonisjs/inertia/vue'
import { CrBadge, CrBanner, CrButton, CrCard, CrEmptyState } from '@rootadmin/ui'
import AppLayout from '~/layouts/app_layout.vue'
import RiskBadge from '~/components/risk_badge.vue'
import { type CatalogEntry, type Json, when } from '~/operations'
import { urlFor } from '~/client'

type Step = { operation: string; title: string; input: Record<string, Json> }
type RunbookView = {
  id: string
  name: string
  description: string | null
  runAsId: number
  runAs: string
  steps: Step[]
  trigger: 'manual' | 'schedule' | 'alert'
  schedule: string | null
  nextRunAt: string | null
  alertRuleId: string | null
  cooldownMinutes: number
  enabled: boolean
  lastRunAt: string | null
}
type RunView = {
  id: string
  runbookId: string
  runbook: string
  trigger: string
  status: string
  step: number
  operationIds: string[]
  error: string | null
  startedAt: string
  finishedAt: string | null
}

const props = defineProps<{
  runbooks: RunbookView[]
  runs: RunView[]
  accounts: { id: number; name: string; kind: string }[]
  alertRules: { id: string; name: string; event: string }[]
  catalog: CatalogEntry[]
  placeholders: string[]
}>()

const op = (name: string, input: Record<string, unknown>) =>
  router.post(urlFor('operations.store'), { name, input: input as Record<string, Json> })

const byName = computed(() => new Map(props.catalog.map((c) => [c.name, c])))
const ruleName = (id: string | null) =>
  props.alertRules.find((r) => r.id === id)?.name ?? 'a deleted rule'

/** A starting input for an operation: its non-secret fields, empty. */
function template(name: string) {
  const def = byName.value.get(name)
  const out: Record<string, string | boolean | Record<string, never>> = {}
  for (const f of def?.fields ?? []) {
    if (f.sensitive) continue
    if (f.type === 'boolean') out[f.name] = false
    else if (f.type === 'json') out[f.name] = {}
    else if (f.name === 'serverId' || f.type === 'server') out[f.name] = '{{serverId}}'
    else if (f.name === 'projectId') out[f.name] = '{{projectId}}'
    else if (f.name === 'addonId') out[f.name] = '{{addonId}}'
    else out[f.name] = ''
  }
  return JSON.stringify(out, null, 2)
}

type DraftStep = { operation: string; input: string }
const blank = () => ({
  id: null as string | null,
  name: '',
  description: '',
  runAsId: props.accounts[0]?.id ?? 0,
  trigger: 'manual' as RunbookView['trigger'],
  schedule: '0 3 * * *',
  alertRuleId: props.alertRules[0]?.id ?? '',
  cooldownMinutes: '15',
  enabled: true,
  steps: [] as DraftStep[],
})
const draft = reactive(blank())
const stepErrors = ref<Record<number, string>>({})
const newOp = ref(props.catalog[0]?.name ?? '')

function addStep() {
  if (!newOp.value) return
  draft.steps.push({ operation: newOp.value, input: template(newOp.value) })
}
function move(i: number, by: number) {
  const j = i + by
  if (j < 0 || j >= draft.steps.length) return
  const [s] = draft.steps.splice(i, 1)
  draft.steps.splice(j, 0, s)
}
function edit(r: RunbookView) {
  Object.assign(draft, {
    id: r.id,
    name: r.name,
    description: r.description ?? '',
    runAsId: r.runAsId,
    trigger: r.trigger,
    schedule: r.schedule ?? '0 3 * * *',
    alertRuleId: r.alertRuleId ?? props.alertRules[0]?.id ?? '',
    cooldownMinutes: String(r.cooldownMinutes),
    enabled: r.enabled,
    steps: r.steps.map((s) => ({
      operation: s.operation,
      input: JSON.stringify(s.input, null, 2),
    })),
  })
  stepErrors.value = {}
  document.getElementById('runbook-editor')?.scrollIntoView({ behavior: 'smooth' })
}
function reset() {
  Object.assign(draft, blank())
  stepErrors.value = {}
}

/** Drop empty optional strings, so the template's blanks are not sent. */
function clean(input: Record<string, unknown>) {
  return Object.fromEntries(Object.entries(input).filter(([, v]) => v !== ''))
}

function save() {
  const errors: Record<number, string> = {}
  const steps = draft.steps.map((s, i) => {
    try {
      const parsed = JSON.parse(s.input || '{}')
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error()
      return { operation: s.operation, input: clean(parsed) }
    } catch {
      errors[i] = 'Write the input as a JSON object, such as {"projectId": "{{projectId}}"}'
      return { operation: s.operation, input: {} }
    }
  })
  stepErrors.value = errors
  if (Object.keys(errors).length) return
  op('runbook.set', {
    ...(draft.id ? { runbookId: draft.id } : {}),
    name: draft.name.trim(),
    description: draft.description.trim() || undefined,
    runAsId: Number(draft.runAsId),
    steps,
    trigger: draft.trigger,
    schedule: draft.trigger === 'schedule' ? draft.schedule.trim() : undefined,
    alertRuleId: draft.trigger === 'alert' ? draft.alertRuleId : undefined,
    cooldownMinutes: Number(draft.cooldownMinutes) || 15,
    enabled: draft.enabled,
  })
}

const confirming = ref<string | null>(null)
function remove(r: RunbookView) {
  if (confirming.value !== r.id) {
    confirming.value = r.id
    return
  }
  confirming.value = null
  op('runbook.remove', { runbookId: r.id })
}
const toggle = (r: RunbookView) =>
  op('runbook.set', {
    runbookId: r.id,
    name: r.name,
    description: r.description ?? undefined,
    runAsId: r.runAsId,
    steps: r.steps.map((s) => ({ operation: s.operation, input: s.input })),
    trigger: r.trigger,
    schedule: r.schedule ?? undefined,
    alertRuleId: r.alertRuleId ?? undefined,
    cooldownMinutes: r.cooldownMinutes,
    enabled: !r.enabled,
  })

const runTone = {
  succeeded: 'success',
  failed: 'critical',
  waiting: 'attention',
  running: 'info',
} as const
const stepsOf = (runbookId: string) => props.runbooks.find((r) => r.id === runbookId)?.steps.length
const inputText = (input: Record<string, unknown>) =>
  Object.entries(input)
    .map(([k, v]) => `${k}: ${String(v)}`)
    .join(', ')
</script>

<template>
  <Head title="Runbooks" />
  <AppLayout title="Runbooks">
    <div class="cr-page-header">
      <div>
        <h1 class="cr-h1">Runbooks</h1>
        <div class="cr-page-header__meta ra-wrap-line">
          A few operations that run one after another: by hand, on a schedule, or when an alert
          fires. Every step is an ordinary operation, so policies, approvals and the audit trail
          apply.
        </div>
      </div>
    </div>

    <div class="ra-ops-grid">
      <div class="cr-stack cr-stack--loose">
        <CrCard v-if="!runbooks.length">
          <div class="cr-card__section">
            <CrEmptyState title="No runbooks yet" icon="list" center
              >For example: when the API's uptime check fails, restart its container and ping the
              server.</CrEmptyState
            >
          </div>
        </CrCard>

        <CrCard v-for="r in runbooks" :key="r.id" :title="r.name">
          <template #actions>
            <CrBadge :tone="r.enabled ? 'success' : undefined">{{
              r.enabled ? 'On' : 'Off'
            }}</CrBadge>
          </template>
          <div class="cr-card__section cr-stack">
            <p v-if="r.description" class="cr-text-secondary" style="margin: 0">
              {{ r.description }}
            </p>
            <div class="cr-text-sm cr-text-secondary">
              <template v-if="r.trigger === 'manual'">Runs when someone starts it</template>
              <template v-else-if="r.trigger === 'schedule'"
                >Runs on <code class="cr-mono">{{ r.schedule }}</code> (UTC)<template
                  v-if="r.nextRunAt"
                >
                  · next {{ when(r.nextRunAt) }}</template
                ></template
              >
              <template v-else
                >Runs when <strong>{{ ruleName(r.alertRuleId) }}</strong> fires, at most every
                {{ r.cooldownMinutes }} min</template
              >
              · as <strong>{{ r.runAs }}</strong>
              <template v-if="r.lastRunAt"> · last {{ when(r.lastRunAt) }}</template>
            </div>
            <ol class="ra-steps">
              <li v-for="(s, i) in r.steps" :key="i">
                <span class="cr-text-strong">{{ s.title }}</span>
                <code class="cr-mono cr-text-sm ra-step-op">{{ s.operation }}</code>
                <div
                  v-if="Object.keys(s.input).length"
                  class="cr-text-muted cr-text-sm ra-copilot-text"
                >
                  {{ inputText(s.input) }}
                </div>
              </li>
            </ol>
            <div class="cr-inline">
              <CrButton
                size="sm"
                variant="primary"
                :disabled="!r.enabled"
                @click="op('runbook.run', { runbookId: r.id })"
                >Run now</CrButton
              >
              <CrButton size="sm" @click="edit(r)">Edit</CrButton>
              <CrButton size="sm" variant="plain" @click="toggle(r)">{{
                r.enabled ? 'Turn off' : 'Turn on'
              }}</CrButton>
              <CrButton size="sm" variant="plain" @click="remove(r)">{{
                confirming === r.id ? 'Click again to delete' : 'Delete'
              }}</CrButton>
            </div>
          </div>
        </CrCard>

        <CrCard title="Recent runs">
          <div v-if="!runs.length" class="cr-card__section cr-text-secondary">No runs yet.</div>
          <div v-else class="cr-table-wrap">
            <table class="cr-table">
              <thead>
                <tr>
                  <th>Runbook</th>
                  <th>Status</th>
                  <th>Steps</th>
                  <th>Started</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="run in runs" :key="run.id">
                  <td>
                    <span class="cr-text-strong">{{ run.runbook }}</span>
                    <div class="cr-text-muted cr-text-sm">{{ run.trigger }}</div>
                  </td>
                  <td>
                    <CrBadge :tone="runTone[run.status as keyof typeof runTone]">{{
                      run.status === 'waiting' ? 'waiting for approval' : run.status
                    }}</CrBadge>
                    <div v-if="run.error" class="cr-field__error ra-wrap-line">{{ run.error }}</div>
                  </td>
                  <td class="ra-actions">
                    <span class="cr-inline">
                      <Link
                        v-for="(id, i) in run.operationIds"
                        :key="id"
                        route="operations.show"
                        :params="{ id }"
                        >{{ i + 1 }}</Link
                      >
                      <span class="cr-text-muted"
                        >of {{ stepsOf(run.runbookId) ?? run.operationIds.length }}</span
                      >
                    </span>
                  </td>
                  <td class="cr-text-sm">{{ when(run.startedAt) }}</td>
                </tr>
              </tbody>
            </table>
          </div>
        </CrCard>
      </div>

      <CrCard id="runbook-editor" :title="draft.id ? 'Edit runbook' : 'New runbook'">
        <form class="cr-card__section cr-stack" @submit.prevent="save">
          <div class="cr-field">
            <label class="cr-field__label" for="rb-name">Name</label>
            <input id="rb-name" v-model="draft.name" class="cr-input" maxlength="80" required />
          </div>
          <div class="cr-field">
            <label class="cr-field__label" for="rb-desc">What it is for</label>
            <input id="rb-desc" v-model="draft.description" class="cr-input" maxlength="280" />
          </div>
          <div class="cr-field">
            <label class="cr-field__label" for="rb-as">Runs as</label>
            <select id="rb-as" v-model="draft.runAsId" class="cr-select">
              <option v-for="a in accounts" :key="a.id" :value="a.id">
                {{ a.name }}{{ a.kind === 'agent' ? ' (AI agent, its policy applies)' : '' }}
              </option>
            </select>
          </div>
          <div class="cr-field">
            <label class="cr-field__label" for="rb-trigger">Starts</label>
            <select id="rb-trigger" v-model="draft.trigger" class="cr-select">
              <option value="manual">By hand</option>
              <option value="schedule">On a schedule</option>
              <option value="alert" :disabled="!alertRules.length">When an alert fires</option>
            </select>
          </div>
          <div v-if="draft.trigger === 'schedule'" class="cr-field">
            <label class="cr-field__label" for="rb-cron">Schedule (cron, UTC)</label>
            <input
              id="rb-cron"
              v-model="draft.schedule"
              class="cr-input cr-mono"
              placeholder="0 3 * * *"
            />
          </div>
          <template v-if="draft.trigger === 'alert'">
            <div class="cr-field">
              <label class="cr-field__label" for="rb-rule">Alert rule</label>
              <select id="rb-rule" v-model="draft.alertRuleId" class="cr-select">
                <option v-for="a in alertRules" :key="a.id" :value="a.id">
                  {{ a.name }} ({{ a.event }})
                </option>
              </select>
            </div>
            <div class="cr-field">
              <label class="cr-field__label" for="rb-cool">At most once every (minutes)</label>
              <input
                id="rb-cool"
                v-model="draft.cooldownMinutes"
                class="cr-input"
                inputmode="numeric"
              />
            </div>
          </template>
          <label class="cr-switch">
            <input v-model="draft.enabled" type="checkbox" />
            <span>On</span>
          </label>

          <div class="cr-field">
            <span class="cr-field__label">Steps</span>
            <p class="cr-field__help" style="margin: 0">
              Run in order; a failed or rejected step stops the run. Inputs can use
              <template v-for="p in placeholders" :key="p"
                ><code class="cr-mono" v-text="'{{' + p + '}}'" />{{ ' ' }}</template
              >
              from the alert that started it.
            </p>
          </div>
          <div v-for="(s, i) in draft.steps" :key="i" class="ra-step-edit">
            <div class="cr-inline ra-agent-policy">
              <span class="cr-text-strong"
                >{{ i + 1 }}. {{ byName.get(s.operation)?.title ?? s.operation }}</span
              >
              <span class="cr-inline">
                <RiskBadge v-if="byName.get(s.operation)" :risk="byName.get(s.operation)!.risk" />
                <button
                  class="cr-btn cr-btn--sm cr-btn--plain cr-btn--icon"
                  type="button"
                  aria-label="Move up"
                  @click="move(i, -1)"
                >
                  ↑
                </button>
                <button
                  class="cr-btn cr-btn--sm cr-btn--plain cr-btn--icon"
                  type="button"
                  aria-label="Move down"
                  @click="move(i, 1)"
                >
                  ↓
                </button>
                <button
                  class="cr-btn cr-btn--sm cr-btn--plain"
                  type="button"
                  @click="draft.steps.splice(i, 1)"
                >
                  Remove
                </button>
              </span>
            </div>
            <textarea
              v-model="s.input"
              class="cr-textarea cr-mono ra-step-input"
              rows="4"
              :aria-label="`Input for step ${i + 1}`"
              spellcheck="false"
            />
            <p v-if="stepErrors[i]" class="cr-field__error">{{ stepErrors[i] }}</p>
          </div>
          <div class="cr-inline ra-add-step">
            <select v-model="newOp" class="cr-select" aria-label="Operation to add">
              <option v-for="c in catalog" :key="c.name" :value="c.name">
                {{ c.title }} ({{ c.name }})
              </option>
            </select>
            <CrButton size="sm" @click="addStep">Add step</CrButton>
          </div>
          <CrBanner v-if="!draft.steps.length" tone="info">Add at least one step.</CrBanner>

          <div class="cr-inline">
            <CrButton
              type="submit"
              variant="primary"
              :disabled="!draft.steps.length || !draft.name.trim()"
              >Save runbook</CrButton
            >
            <CrButton v-if="draft.id" variant="plain" @click="reset">Cancel</CrButton>
          </div>
        </form>
      </CrCard>
    </div>
  </AppLayout>
</template>
