<script setup lang="ts">
import { computed, reactive, ref } from 'vue'
import { Head, router } from '@inertiajs/vue3'
import { Link } from '@adonisjs/inertia/vue'
import { CrBadge, CrBanner, CrButton, CrCard, CrEmptyState } from '@rootadmin/ui'
import AppLayout from '~/layouts/app_layout.vue'
import PeopleCard from '~/components/people_card.vue'
import UsageRows from '~/components/usage_rows.vue'
import BrandForm, { type BrandView } from '~/components/brand_form.vue'
import DomainClaimsCard from '~/components/domain_claims_card.vue'
import { urlFor } from '~/client'
import { type Json, when } from '~/operations'
import { statusLabel, type CustomerView, type PackageView, type PoolView } from '~/customers'

const props = defineProps<{
  reseller: {
    id: string
    name: string
    email: string | null
    externalRef: string | null
    notes: string | null
    status: string
    suspendedAt: string | null
    suspendReason: string | null
    packageId: string | null
    pool: string | null
  }
  pools: { id: string; name: string }[]
  pool: PoolView
  customers: CustomerView[]
  packages: PackageView[]
  brandForm: BrandView
  claims: {
    id: string
    hostname: string
    verified: boolean
    record: { name: string; value: string }
    lastError: string | null
  }[]
  servers: { id: string; name: string }[]
  assigned: string[]
  people: { id: number; email: string; fullName: string | null; disabled: boolean }[]
  invites: { id: number; email: string; expiresAt: string | null }[]
}>()

const op = (name: string, input: Record<string, Json>) =>
  router.post(urlFor('operations.store'), { name, input })
const suspended = computed(() => props.reseller.status !== 'active')
const suspend = reactive({ reason: '', asking: false })

const edit = reactive({
  name: props.reseller.name,
  packageId: props.reseller.packageId ?? '',
  email: props.reseller.email ?? '',
  externalRef: props.reseller.externalRef ?? '',
  notes: props.reseller.notes ?? '',
})
const save = () =>
  op('reseller.set', {
    resellerId: props.reseller.id,
    name: edit.name.trim(),
    packageId: edit.packageId || null,
    email: edit.email.trim() || null,
    externalRef: edit.externalRef.trim() || null,
    notes: edit.notes.trim() || null,
  })
const picked = ref<string[]>([...props.assigned])
const saveServers = () =>
  op('reseller.servers.set', { resellerId: props.reseller.id, serverIds: picked.value })
const empty = computed(
  () => !props.customers.length && !props.packages.length && !props.people.length
)
</script>

<template>
  <Head :title="reseller.name" />
  <AppLayout :title="reseller.name">
    <div class="cr-page-header">
      <div>
        <Link route="resellers.index" class="cr-text-muted cr-text-sm">← Resellers</Link>
        <h1 class="cr-h1">
          {{ reseller.name }}
          <CrBadge v-if="suspended" tone="critical">{{ statusLabel(reseller.status) }}</CrBadge>
          <CrBadge v-else tone="success">Active</CrBadge>
        </h1>
        <div class="cr-page-header__meta">
          {{ reseller.pool ? `${reseller.pool} pool` : 'No pool limit' }}
          <template v-if="reseller.externalRef">
            · billing ref <code class="cr-mono">{{ reseller.externalRef }}</code></template
          >
          <template v-if="reseller.email"> · {{ reseller.email }}</template>
        </div>
      </div>
      <div class="cr-page-header__actions">
        <CrButton
          v-if="suspended"
          variant="primary"
          @click="op('reseller.unsuspend', { resellerId: reseller.id })"
          >Unsuspend</CrButton
        >
        <CrButton v-else-if="!suspend.asking" variant="critical" @click="suspend.asking = true"
          >Suspend</CrButton
        >
      </div>
    </div>

    <CrBanner v-if="suspended" tone="critical" class="ra-gap">
      Suspended {{ when(reseller.suspendedAt) }}: {{ reseller.suspendReason }}. Its customers' sites
      show an "unavailable" page and its people cannot change anything. Unsuspending brings back the
      customers suspended with it.
    </CrBanner>

    <CrCard v-if="suspend.asking && !suspended" title="Suspend this reseller" class="ra-gap">
      <form
        class="cr-card__section cr-stack"
        @submit.prevent="
          op('reseller.suspend', { resellerId: reseller.id, reason: suspend.reason.trim() })
        "
      >
        <p class="cr-text-secondary">
          All {{ customers.length }} of its customers are suspended too: every container of their
          projects stops and visitors see an "unavailable" page.
        </p>
        <div class="cr-field">
          <label class="cr-field__label" for="suspend-reason">Reason</label>
          <input
            id="suspend-reason"
            v-model="suspend.reason"
            class="cr-input"
            maxlength="300"
            placeholder="e.g. Invoice overdue"
            required
          />
        </div>
        <div class="cr-inline">
          <CrButton type="submit" variant="critical">Suspend now</CrButton>
          <CrButton variant="plain" @click="suspend.asking = false">Cancel</CrButton>
        </div>
      </form>
    </CrCard>

    <div class="ra-ops-grid">
      <div class="cr-stack cr-stack--loose">
        <CrCard title="Pool usage">
          <div class="cr-card__section cr-stack">
            <UsageRows :rows="pool.rows" />
            <p v-if="pool.overLimits.length" class="cr-text-sm ra-text-critical">
              Over its pool: {{ pool.overLimits.join(', ') }}.
            </p>
          </div>
        </CrCard>

        <CrCard title="Customers">
          <div v-if="!customers.length" class="cr-card__section">
            <CrEmptyState title="No customers yet" icon="users" center
              >The reseller adds its own customers once signed in.</CrEmptyState
            >
          </div>
          <div v-else class="cr-table-wrap">
            <table class="cr-table">
              <thead>
                <tr>
                  <th>Customer</th>
                  <th>Package</th>
                  <th>Projects</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="c in customers" :key="c.id">
                  <td>
                    <Link route="customers.show" :params="{ id: c.id }">{{ c.name }}</Link>
                  </td>
                  <td>{{ c.package }}</td>
                  <td>{{ c.usage.projects }}</td>
                  <td>
                    <CrBadge v-if="c.status !== 'active'" tone="critical">{{
                      statusLabel(c.status)
                    }}</CrBadge>
                    <CrBadge v-else tone="success">Active</CrBadge>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
          <div v-if="packages.length" class="cr-card__section cr-text-sm cr-text-muted">
            Its packages: {{ packages.map((p) => p.name).join(', ') }}
          </div>
        </CrCard>

        <PeopleCard
          title="Reseller access"
          :people="people"
          :invites="invites"
          :invite-url="urlFor('resellers.invite', { id: reseller.id })"
          :toggle-url="(id: number) => urlFor('settings.team.toggle', { id })"
          placeholder="name@reseller.example"
        >
          <p class="cr-text-sm cr-text-secondary">
            People you invite manage this reseller's customers, packages and brand. They never see
            your servers, other resellers or your own customers.
          </p>
        </PeopleCard>
      </div>

      <div class="cr-stack cr-stack--loose">
        <CrCard title="Details">
          <form class="cr-card__section cr-stack" @submit.prevent="save">
            <div class="cr-field">
              <label class="cr-field__label" for="edit-name">Name</label>
              <input id="edit-name" v-model="edit.name" class="cr-input" maxlength="120" required />
            </div>
            <div class="cr-field">
              <label class="cr-field__label" for="edit-pool">Pool</label>
              <select id="edit-pool" v-model="edit.packageId" class="cr-select">
                <option value="">No limit</option>
                <option v-for="p in pools" :key="p.id" :value="p.id">{{ p.name }}</option>
              </select>
            </div>
            <div class="cr-field">
              <label class="cr-field__label" for="edit-email">Contact email</label>
              <input id="edit-email" v-model="edit.email" type="email" class="cr-input" />
            </div>
            <div class="cr-field">
              <label class="cr-field__label" for="edit-ref">Billing reference</label>
              <input id="edit-ref" v-model="edit.externalRef" class="cr-input cr-mono" />
            </div>
            <div class="cr-field">
              <label class="cr-field__label" for="edit-notes">Notes</label>
              <textarea
                id="edit-notes"
                v-model="edit.notes"
                class="cr-textarea"
                rows="3"
              ></textarea>
            </div>
            <div class="cr-inline">
              <CrButton type="submit" variant="primary">Save</CrButton>
              <CrButton
                v-if="empty"
                variant="plain"
                @click="op('reseller.remove', { resellerId: reseller.id })"
                >Remove reseller</CrButton
              >
            </div>
          </form>
        </CrCard>

        <CrCard title="Servers">
          <form class="cr-card__section cr-stack" @submit.prevent="saveServers">
            <p class="cr-text-sm cr-text-secondary">
              The reseller can create its customers' projects on these servers. It never sees their
              addresses or anything else running on them.
            </p>
            <label v-for="s in servers" :key="s.id" class="cr-check">
              <input v-model="picked" type="checkbox" :value="s.id" />
              <span>{{ s.name }}</span>
            </label>
            <p v-if="!servers.length" class="cr-text-muted cr-text-sm">No servers yet.</p>
            <div>
              <CrButton type="submit" size="sm">Save servers</CrButton>
            </div>
          </form>
        </CrCard>

        <DomainClaimsCard :reseller-id="reseller.id" :claims="claims" />

        <CrCard title="Brand">
          <div class="cr-card__section">
            <p class="cr-text-sm cr-text-secondary">
              What the reseller's people and its customers' people see. The reseller can change it
              too.
            </p>
          </div>
          <BrandForm
            :brand="brandForm"
            operation="reseller.brand.set"
            :input="{ resellerId: reseller.id }"
            :name-placeholder="reseller.name"
          />
        </CrCard>
      </div>
    </div>
  </AppLayout>
</template>
