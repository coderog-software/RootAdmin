<script setup lang="ts">
import { reactive } from 'vue'
import { Head, router } from '@inertiajs/vue3'
import { Link } from '@adonisjs/inertia/vue'
import { CrBadge, CrButton, CrCard, CrEmptyState } from '@rootadmin/ui'
import AppLayout from '~/layouts/app_layout.vue'
import { urlFor } from '~/client'
import type { Json } from '~/operations'
import { statusLabel, type Usage } from '~/customers'

defineProps<{
  resellers: {
    id: string
    name: string
    email: string | null
    externalRef: string | null
    status: string
    pool: string | null
    customers: number
    usage: Usage
    overLimits: string[]
  }[]
  pools: { id: string; name: string }[]
}>()

const form = reactive({ name: '', packageId: '', email: '', externalRef: '' })
function add() {
  const input: Record<string, Json> = { name: form.name.trim() }
  if (form.packageId) input.packageId = form.packageId
  if (form.email.trim()) input.email = form.email.trim()
  if (form.externalRef.trim()) input.externalRef = form.externalRef.trim()
  router.post(urlFor('operations.store'), { name: 'reseller.set', input })
}
</script>

<template>
  <Head title="Resellers" />
  <AppLayout title="Resellers">
    <div class="cr-page-header">
      <div>
        <h1 class="cr-h1">Resellers</h1>
        <div class="cr-page-header__meta ra-wrap-line">
          Resellers sign in to manage their own customers and packages, within a pool you set, and
          can show the panel under their own brand. Projects, domains and servers stay with you.
        </div>
      </div>
    </div>

    <div class="ra-ops-grid">
      <CrCard title="Resellers">
        <div v-if="!resellers.length" class="cr-card__section">
          <CrEmptyState title="No resellers yet" icon="store" center
            >Add one with the form.</CrEmptyState
          >
        </div>
        <div v-else class="cr-table-wrap">
          <table class="cr-table">
            <thead>
              <tr>
                <th>Reseller</th>
                <th>Pool</th>
                <th>Customers</th>
                <th>Memory</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="r in resellers" :key="r.id">
                <td>
                  <Link route="resellers.show" :params="{ id: r.id }" class="cr-text-strong">{{
                    r.name
                  }}</Link>
                  <div v-if="r.externalRef" class="cr-text-muted cr-text-sm">
                    Billing ref <code class="cr-mono">{{ r.externalRef }}</code>
                  </div>
                </td>
                <td>{{ r.pool ?? 'No limit' }}</td>
                <td>{{ r.customers }}</td>
                <td>{{ r.usage.memoryMb }} MB</td>
                <td>
                  <CrBadge v-if="r.status !== 'active'" tone="critical">{{
                    statusLabel(r.status)
                  }}</CrBadge>
                  <CrBadge v-else-if="r.overLimits.length" tone="warning">Over pool</CrBadge>
                  <CrBadge v-else tone="success">Active</CrBadge>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </CrCard>

      <CrCard title="Add a reseller">
        <form class="cr-card__section cr-stack" @submit.prevent="add">
          <div class="cr-field">
            <label class="cr-field__label" for="reseller-name">Name</label>
            <input
              id="reseller-name"
              v-model="form.name"
              class="cr-input"
              maxlength="120"
              placeholder="e.g. Northwind Hosting"
              required
            />
          </div>
          <div class="cr-field">
            <label class="cr-field__label" for="reseller-pool">Pool</label>
            <select id="reseller-pool" v-model="form.packageId" class="cr-select">
              <option value="">No limit</option>
              <option v-for="p in pools" :key="p.id" :value="p.id">{{ p.name }}</option>
            </select>
            <div class="cr-field__help">
              One of your packages. Its limits cover all the reseller's customers together.
            </div>
          </div>
          <div class="cr-field">
            <label class="cr-field__label" for="reseller-email">Contact email</label>
            <input
              id="reseller-email"
              v-model="form.email"
              type="email"
              class="cr-input"
              maxlength="254"
            />
          </div>
          <div class="cr-field">
            <label class="cr-field__label" for="reseller-ref">Billing reference</label>
            <input
              id="reseller-ref"
              v-model="form.externalRef"
              class="cr-input cr-mono"
              maxlength="120"
              placeholder="Optional"
            />
          </div>
          <div>
            <CrButton type="submit" variant="primary">Add reseller</CrButton>
          </div>
        </form>
      </CrCard>
    </div>
  </AppLayout>
</template>
