<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { Head, router } from '@inertiajs/vue3'
import { Form, Link } from '@adonisjs/inertia/vue'
import { CrBanner, CrBadge, CrButton, CrCard } from '@rootadmin/ui'
import AppLayout from '~/layouts/app_layout.vue'
import OpStatus from '~/components/op_status.vue'
import RiskBadge from '~/components/risk_badge.vue'
import ExplainButton from '~/components/explain_button.vue'
import { type CatalogEntry, type OperationView, viaLabel, when } from '~/operations'

const props = defineProps<{
  operation: OperationView
  definition: CatalogEntry | null
  decidedBy: string | null
  canDecide: boolean
  canCancel: boolean
  events: {
    id: number
    at: number
    action: string
    outcome: string
    actorName: string | null
    actorKind: string
  }[]
}>()

const op = computed(() => props.operation)
const live = computed(() => ['queued', 'running'].includes(op.value.status))
const pretty = (v: unknown) => JSON.stringify(v, null, 2)
const hasInput = computed(() => Object.keys(op.value.input).length > 0)
const eventLabel: Record<string, string> = {
  'operation.requested': 'Requested',
  'operation.approved': 'Approved',
  'operation.rejected': 'Rejected',
  'operation.cancelled': 'Cancelled',
  'operation.succeeded': 'Succeeded',
  'operation.failed': 'Failed',
  'operation.retrying': 'Attempt failed, retrying',
  'operation.recovered': 'Recovered after restart',
}

// Follow queued and running operations until they finish.
const timer = ref<ReturnType<typeof setInterval>>()
onMounted(() => {
  timer.value = setInterval(() => {
    if (live.value) router.reload({ only: ['operation', 'events', 'canCancel'] })
  }, 1500)
})
onBeforeUnmount(() => clearInterval(timer.value))
</script>

<template>
  <Head :title="op.name" />
  <AppLayout title="Operations">
    <div class="cr-page-header">
      <div>
        <Link route="operations.index" class="cr-link">← Operations</Link>
        <h1 class="cr-h1">{{ definition?.title ?? op.name }}</h1>
        <div class="cr-page-header__meta cr-inline">
          <OpStatus :status="op.status" />
          <RiskBadge :risk="op.risk" />
          <code class="cr-mono">{{ op.name }} v{{ op.version }}</code>
        </div>
      </div>
      <div class="cr-inline">
        <Link
          v-if="canCancel"
          route="operations.cancel"
          :params="{ id: op.id }"
          method="post"
          as="button"
          class="cr-btn"
          >Cancel</Link
        >
      </div>
    </div>

    <div class="cr-stack cr-stack--loose">
      <CrCard v-if="op.status === 'awaiting_approval'" title="Approval needed">
        <div class="cr-card__section cr-stack">
          <p style="margin: 0">
            {{ op.actor.kind === 'agent' ? 'The AI agent' : '' }}
            <strong>{{ op.actor.name }}</strong> asked to run this
            <strong>{{ op.risk }}-risk</strong> operation. Check the input below before you decide.
          </p>
          <Form
            v-if="canDecide"
            v-slot="{ processing }"
            route="operations.approve"
            :params="{ id: op.id }"
            class="ra-form"
          >
            <div class="cr-field">
              <label class="cr-field__label" for="note">Note (optional)</label>
              <input id="note" name="note" class="cr-input" maxlength="280" />
            </div>
            <div class="cr-inline">
              <CrButton type="submit" variant="primary" :loading="processing">Approve</CrButton>
              <Link
                route="operations.reject"
                :params="{ id: op.id }"
                method="post"
                as="button"
                class="cr-btn cr-btn--critical"
                >Reject</Link
              >
            </div>
          </Form>
          <p v-else class="cr-text-secondary" style="margin: 0">
            {{ op.fromApp ? 'The person who connected this app, or an admin,' : 'Another admin' }}
            needs to approve this request.
          </p>
        </div>
      </CrCard>

      <CrBanner v-if="op.status === 'needs_recovery'" tone="warning" title="Interrupted">
        {{ op.error }}
      </CrBanner>
      <CrBanner v-else-if="op.status === 'failed'" tone="critical" title="Failed">
        {{ op.error }}
        <template #actions>
          <ExplainButton
            :prompt="`Why did operation ${op.id} (${op.name}) fail, and how do I fix it?`"
          />
        </template>
      </CrBanner>
      <CrBanner v-else-if="op.error && live" tone="warning" title="Last attempt failed">
        {{ op.error }} Retrying{{ op.runAfter ? ` after ${when(op.runAfter)}` : '' }}.
      </CrBanner>

      <div class="ra-ops-grid">
        <div class="cr-stack cr-stack--loose">
          <CrCard title="Input">
            <div class="cr-card__section">
              <pre v-if="hasInput" class="ra-json">{{ pretty(op.input) }}</pre>
              <p v-else class="cr-text-secondary" style="margin: 0">No input</p>
            </div>
          </CrCard>
          <CrCard v-if="op.result !== null" title="Result">
            <div class="cr-card__section">
              <pre class="ra-json">{{ pretty(op.result) }}</pre>
            </div>
          </CrCard>
        </div>

        <div class="cr-stack cr-stack--loose">
          <CrCard title="Details">
            <div class="cr-card__section">
              <div class="cr-kv">
                <span class="cr-kv__key">Requested by</span>
                <span
                  >{{ op.actor.name ?? 'Unknown' }}
                  <CrBadge v-if="op.actor.kind === 'agent'" tone="magic">AI agent</CrBadge></span
                >
              </div>
              <div class="cr-kv">
                <span class="cr-kv__key">Via</span><span>{{ viaLabel[op.via] ?? op.via }}</span>
              </div>
              <div v-if="decidedBy" class="cr-kv">
                <span class="cr-kv__key">Decided by</span><span>{{ decidedBy }}</span>
              </div>
              <div v-if="op.decisionNote" class="cr-kv">
                <span class="cr-kv__key">Note</span><span>{{ op.decisionNote }}</span>
              </div>
              <div class="cr-kv">
                <span class="cr-kv__key">Attempts</span
                ><span>{{ op.attempts }} of {{ op.maxAttempts }}</span>
              </div>
              <div class="cr-kv">
                <span class="cr-kv__key">ID</span><code class="ra-hash">{{ op.id }}</code>
              </div>
            </div>
          </CrCard>

          <CrCard title="Timeline">
            <div class="cr-card__section">
              <ol class="cr-timeline" style="margin-top: 0">
                <li
                  v-for="e in events"
                  :key="e.id"
                  :class="[
                    'cr-timeline__item',
                    e.outcome === 'success' && 'cr-timeline__item--success',
                    e.outcome === 'pending' && 'cr-timeline__item--brand',
                  ]"
                >
                  <div class="cr-timeline__body">
                    <div class="cr-text-strong">{{ eventLabel[e.action] ?? e.action }}</div>
                    <div class="cr-text-muted">{{ e.actorName ?? e.actorKind }}</div>
                  </div>
                  <span class="cr-timeline__time">{{ when(e.at) }}</span>
                </li>
              </ol>
            </div>
          </CrCard>
        </div>
      </div>
    </div>
  </AppLayout>
</template>
