<script setup lang="ts">
import { reactive } from 'vue'
import { Head, router } from '@inertiajs/vue3'
import { Link } from '@adonisjs/inertia/vue'
import { CrBadge, CrButton, CrCard, CrEmptyState } from '@rootadmin/ui'
import AppLayout from '~/layouts/app_layout.vue'
import OpStatus from '~/components/op_status.vue'
import RiskBadge from '~/components/risk_badge.vue'
import { type OperationView, viaLabel, when } from '~/operations'
import { urlFor } from '~/client'

type Waiting = OperationView & { title: string; canDecide: boolean; why: string | null }
type Decided = OperationView & { title: string; decidedBy: string | null }

defineProps<{ waiting: Waiting[]; decided: Decided[] }>()

const notes = reactive<Record<string, string>>({})
const busy = reactive<Record<string, boolean>>({})
function decide(op: Waiting, approve: boolean) {
  busy[op.id] = true
  router.post(
    urlFor(approve ? 'operations.approve' : 'operations.reject', { id: op.id }),
    { note: notes[op.id]?.trim() || null },
    { preserveScroll: true, onFinish: () => (busy[op.id] = false) }
  )
}
const hasInput = (op: OperationView) => Object.keys(op.input ?? {}).length > 0
</script>

<template>
  <Head title="Approvals" />
  <AppLayout title="Approvals">
    <div class="cr-page-header">
      <div>
        <h1 class="cr-h1">Approvals</h1>
        <div class="cr-page-header__meta ra-wrap-line">
          Requests waiting for a person: critical operations, what AI agents may not run on their
          own under their policy, and high-risk requests from connected apps.
        </div>
      </div>
    </div>

    <div class="cr-stack cr-stack--loose">
      <CrCard v-if="!waiting.length">
        <div class="cr-card__section">
          <CrEmptyState title="Nothing is waiting" icon="inbox" center
            >New requests that need approval show up here.</CrEmptyState
          >
        </div>
      </CrCard>

      <CrCard v-for="op in waiting" :key="op.id" :title="op.title">
        <template #actions>
          <RiskBadge :risk="op.risk" />
          <Link route="operations.show" :params="{ id: op.id }" class="cr-text-sm">Details</Link>
        </template>
        <div class="cr-card__section cr-stack">
          <div class="cr-inline cr-text-secondary cr-text-sm">
            <CrBadge :tone="op.actor.kind === 'agent' || op.fromApp ? 'magic' : undefined">{{
              op.actor.kind === 'agent' ? 'AI agent' : op.fromApp ? 'Connected app' : 'Person'
            }}</CrBadge>
            <Link
              v-if="op.actor.kind === 'agent' && op.actor.id"
              route="agents.show"
              :params="{ id: op.actor.id }"
              >{{ op.actor.name }}</Link
            >
            <span v-else class="cr-text-strong">{{ op.actor.name }}</span>
            <span>via {{ viaLabel[op.via] ?? op.via }} · {{ when(op.createdAt) }}</span>
            <code class="cr-mono">{{ op.name }}</code>
          </div>
          <pre v-if="hasInput(op)" class="ra-json">{{ JSON.stringify(op.input, null, 2) }}</pre>
          <template v-if="op.canDecide">
            <div class="cr-field">
              <label class="cr-field__label" :for="`note-${op.id}`">Note (optional)</label>
              <input
                :id="`note-${op.id}`"
                v-model="notes[op.id]"
                class="cr-input"
                maxlength="280"
              />
            </div>
            <div class="cr-inline">
              <CrButton variant="primary" :disabled="busy[op.id]" @click="decide(op, true)"
                >Approve</CrButton
              >
              <CrButton variant="critical" :disabled="busy[op.id]" @click="decide(op, false)"
                >Reject</CrButton
              >
            </div>
          </template>
          <p v-else class="cr-text-secondary" style="margin: 0">{{ op.why }}</p>
        </div>
      </CrCard>

      <CrCard v-if="decided.length" title="Recently decided">
        <div class="cr-table-wrap">
          <table class="cr-table">
            <thead>
              <tr>
                <th>Operation</th>
                <th>Requested by</th>
                <th>Decided by</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="op in decided" :key="op.id">
                <td>
                  <Link route="operations.show" :params="{ id: op.id }">{{ op.title }}</Link>
                </td>
                <td>
                  {{ op.actor.name }}
                  <span v-if="op.actor.kind === 'agent'" class="cr-text-muted">(agent)</span>
                </td>
                <td>
                  {{ op.decidedBy ?? '—' }}
                  <div class="cr-text-muted cr-text-sm">{{ when(op.decidedAt) }}</div>
                </td>
                <td><OpStatus :status="op.status" /></td>
              </tr>
            </tbody>
          </table>
        </div>
      </CrCard>
    </div>
  </AppLayout>
</template>
