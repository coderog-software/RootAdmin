<script setup lang="ts">
import { Head } from '@inertiajs/vue3'
import { Link } from '@adonisjs/inertia/vue'
import { CrBanner, CrCard, CrEmptyState } from '@rootadmin/ui'
import AppLayout from '~/layouts/app_layout.vue'
import OpStatus from '~/components/op_status.vue'
import RiskBadge from '~/components/risk_badge.vue'
import RunOperation from '~/components/run_operation.vue'
import { type CatalogEntry, type OperationView, viaLabel, when } from '~/operations'

defineProps<{
  operations: OperationView[]
  meta: { page: number; lastPage: number; total: number }
  status: string
  awaitingApproval: number
  catalog: CatalogEntry[]
  servers: { id: string; name: string }[]
}>()

const filters = [
  { status: '', label: 'All' },
  { status: 'awaiting_approval', label: 'Awaiting approval' },
  { status: 'queued', label: 'Queued' },
  { status: 'running', label: 'Running' },
  { status: 'failed', label: 'Failed' },
  { status: 'needs_recovery', label: 'Needs recovery' },
]
const qs = (status: string, page = 1) => ({
  ...(status ? { status } : {}),
  ...(page > 1 ? { page: String(page) } : {}),
})
</script>

<template>
  <Head title="Operations" />
  <AppLayout title="Operations">
    <div class="cr-page-header">
      <div>
        <h1 class="cr-h1">Operations</h1>
        <div class="cr-page-header__meta">
          Every change, by people, API tokens and AI agents, runs here as an audited operation.
        </div>
      </div>
    </div>

    <div class="cr-stack cr-stack--loose">
      <CrBanner v-if="awaitingApproval" tone="warning" title="Waiting for approval">
        {{ awaitingApproval }} operation{{ awaitingApproval > 1 ? 's are' : ' is' }} waiting for an
        admin to approve or reject.
        <Link route="operations.index" :qs="{ status: 'awaiting_approval' }" class="cr-link"
          >Review</Link
        >
      </CrBanner>

      <div class="ra-ops-grid">
        <CrCard>
          <div class="cr-card__header">
            <nav class="cr-tabs" aria-label="Filter by status">
              <Link
                v-for="f in filters"
                :key="f.status"
                route="operations.index"
                :qs="qs(f.status)"
                class="cr-tab"
                v-bind="{ 'aria-selected': status === f.status }"
                >{{ f.label }}</Link
              >
            </nav>
          </div>
          <div v-if="operations.length" class="cr-table-wrap">
            <table class="cr-table">
              <thead>
                <tr>
                  <th>Operation</th>
                  <th>Status</th>
                  <th>Requested by</th>
                  <th>When</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="op in operations" :key="op.id">
                  <td>
                    <Link
                      route="operations.show"
                      :params="{ id: op.id }"
                      class="cr-link cr-text-strong"
                      >{{ op.name }}</Link
                    >
                    <div><RiskBadge :risk="op.risk" /></div>
                  </td>
                  <td><OpStatus :status="op.status" /></td>
                  <td>
                    {{ op.actor.name ?? 'Unknown' }}
                    <div class="cr-text-muted">
                      {{ op.actor.kind === 'agent' ? 'AI agent' : op.actor.kind }} ·
                      {{ viaLabel[op.via] ?? op.via }}
                    </div>
                  </td>
                  <td class="cr-text-secondary">{{ when(op.createdAt) }}</td>
                </tr>
              </tbody>
            </table>
          </div>
          <div v-else class="cr-card__section">
            <CrEmptyState title="No operations yet" icon="activity"
              >Request one on the right, or through the API.</CrEmptyState
            >
          </div>
          <div v-if="meta.lastPage > 1" class="cr-card__footer">
            <span class="cr-text-muted">{{ meta.total }} operations</span>
            <nav class="cr-pagination" aria-label="Pages">
              <Link
                v-for="p in Math.min(meta.lastPage, 20)"
                :key="p"
                route="operations.index"
                :qs="qs(status, p)"
                class="cr-btn cr-btn--plain"
                v-bind="{ 'aria-current': p === meta.page ? 'page' : undefined }"
                >{{ p }}</Link
              >
            </nav>
          </div>
        </CrCard>

        <CrCard title="Run an operation">
          <div class="cr-card__section">
            <RunOperation v-if="catalog.length" :catalog="catalog" :servers="servers" />
            <p v-else class="cr-text-secondary">Your role cannot request any operations.</p>
          </div>
        </CrCard>
      </div>
    </div>
  </AppLayout>
</template>
