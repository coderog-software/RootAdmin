<script setup lang="ts">
import { Head } from '@inertiajs/vue3'
import { Form, Link } from '@adonisjs/inertia/vue'
import { CrBadge, CrButton, CrCard, CrEmptyState } from '@rootadmin/ui'
import AppLayout from '~/layouts/app_layout.vue'
import { type Json, viaLabel, when } from '~/operations'

defineProps<{
  events: {
    id: number
    at: number
    actorKind: string
    actorName: string | null
    via: string
    action: string
    target: string | null
    outcome: string
    ip: string | null
    meta: Record<string, Json> | null
    hash: string
  }[]
  meta: { page: number; lastPage: number; total: number }
  action: string
}>()

const tones = {
  success: 'success',
  failure: 'critical',
  denied: 'warning',
  pending: 'info',
} as const
const opId = (target: string | null) =>
  target?.startsWith('operation:') ? target.slice('operation:'.length) : null
const summary = (m: Record<string, Json> | null) =>
  m
    ? Object.entries(m)
        .filter(([, v]) => v !== null && v !== undefined)
        .map(([k, v]) => `${k}: ${typeof v === 'object' ? JSON.stringify(v) : v}`)
        .join(' · ')
    : ''
const pages = (last: number, current: number) =>
  [...new Set([1, current - 1, current, current + 1, last])].filter((p) => p >= 1 && p <= last)
</script>

<template>
  <Head title="Audit trail" />
  <AppLayout title="Audit trail">
    <div class="cr-page-header">
      <div>
        <h1 class="cr-h1">Audit trail</h1>
        <div class="cr-page-header__meta">
          Append-only and hash-chained: each event includes the hash of the one before, so any edit
          or deletion is detected.
        </div>
      </div>
      <Form v-slot="{ processing }" route="audit.verify">
        <CrButton type="submit" icon="shield" :loading="processing">Verify chain</CrButton>
      </Form>
    </div>

    <CrCard>
      <div v-if="events.length" class="cr-table-wrap">
        <table class="cr-table cr-table--compact">
          <thead>
            <tr>
              <th>When</th>
              <th>Actor</th>
              <th>Action</th>
              <th>Outcome</th>
              <th>Details</th>
              <th>Hash</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="e in events" :key="e.id">
              <td class="cr-text-secondary" style="white-space: nowrap">{{ when(e.at) }}</td>
              <td>
                {{ e.actorName ?? (e.actorKind === 'anonymous' ? 'Anonymous' : e.actorKind) }}
                <div class="cr-text-muted">
                  {{ e.actorKind === 'agent' ? 'AI agent' : e.actorKind }} ·
                  {{ viaLabel[e.via] ?? e.via }}<template v-if="e.ip"> · {{ e.ip }}</template>
                </div>
              </td>
              <td>
                <code class="cr-mono">{{ e.action }}</code>
                <div v-if="opId(e.target)">
                  <Link route="operations.show" :params="{ id: opId(e.target)! }" class="cr-link"
                    >View operation</Link
                  >
                </div>
                <div v-else-if="e.target" class="cr-text-muted">{{ e.target }}</div>
              </td>
              <td>
                <CrBadge :tone="tones[e.outcome as keyof typeof tones]">{{ e.outcome }}</CrBadge>
              </td>
              <td class="cr-text-secondary ra-wrap">{{ summary(e.meta) }}</td>
              <td>
                <code class="ra-hash">{{ e.hash }}</code>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      <div v-else class="cr-card__section">
        <CrEmptyState title="No events yet" icon="shield"
          >Sign-ins and changes appear here.</CrEmptyState
        >
      </div>
      <div v-if="meta.lastPage > 1" class="cr-card__footer">
        <span class="cr-text-muted">{{ meta.total }} events</span>
        <nav class="cr-pagination" aria-label="Pages">
          <Link
            v-for="p in pages(meta.lastPage, meta.page)"
            :key="p"
            route="audit.index"
            :qs="{ page: String(p), ...(action ? { action } : {}) }"
            class="cr-btn cr-btn--plain"
            v-bind="{ 'aria-current': p === meta.page ? 'page' : undefined }"
            >{{ p }}</Link
          >
        </nav>
      </div>
    </CrCard>
  </AppLayout>
</template>
