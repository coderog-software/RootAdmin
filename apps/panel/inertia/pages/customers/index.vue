<script setup lang="ts">
import { computed, reactive } from 'vue'
import { Head, router } from '@inertiajs/vue3'
import { Link } from '@adonisjs/inertia/vue'
import { CrBadge, CrBanner, CrButton, CrCard, CrEmptyState } from '@rootadmin/ui'
import AppLayout from '~/layouts/app_layout.vue'
import UsageRows from '~/components/usage_rows.vue'
import { urlFor } from '~/client'
import type { Json } from '~/operations'
import {
  type Area,
  type CustomerView,
  type Limit,
  type PackageView,
  type PoolView,
  limitOf,
  usedOf,
  statusLabel,
} from '~/customers'

const props = defineProps<{
  area: Area
  packages: PackageView[]
  customers: CustomerView[]
  limits: Limit[]
  // A reseller's own area (M17 part 3).
  reseller?: { name: string; status: string; suspendReason: string | null }
  pool?: PoolView
}>()
const mine = computed(() => props.area === 'reseller')
const suspended = computed(() => props.reseller?.status === 'suspended')
const showReseller = computed(() => !mine.value && props.customers.some((c) => c.reseller))

const op = (name: string, input: Record<string, Json>) =>
  router.post(urlFor('operations.store'), { name, input })

const byId = computed(() => new Map(props.packages.map((p) => [p.packageId, p])))
const maxOf = (c: CustomerView, key: Limit['key']) => {
  const l = props.limits.find((x) => x.key === key)
  return l ? limitOf(byId.value.get(c.packageId), l) : null
}

const customer = reactive({ name: '', packageId: '', email: '', externalRef: '' })
function addCustomer() {
  const input: Record<string, Json> = {
    name: customer.name.trim(),
    packageId: customer.packageId || props.packages[0]?.packageId,
  }
  if (customer.email.trim()) input.email = customer.email.trim()
  if (customer.externalRef.trim()) input.externalRef = customer.externalRef.trim()
  op('customer.set', input)
}

const blankPackage = () => ({
  packageId: '',
  name: '',
  copyMemoryMb: '512',
  copyCpus: '1',
  max: Object.fromEntries(props.limits.map((l) => [l.column, ''])) as Record<string, string>,
})
const pkg = reactive(blankPackage())
function editPackage(p: PackageView) {
  Object.assign(pkg, {
    packageId: p.packageId,
    name: p.name,
    copyMemoryMb: String(p.copyMemoryMb),
    copyCpus: String(p.copyCpus),
    max: Object.fromEntries(
      props.limits.map((l) => [l.column, p[l.column] === null ? '' : String(p[l.column])])
    ),
  })
  document.getElementById('package-editor')?.scrollIntoView({ behavior: 'smooth' })
}
function savePackage() {
  const input: Record<string, Json> = {
    name: pkg.name.trim(),
    copyMemoryMb: Number(pkg.copyMemoryMb),
    copyCpus: Number(pkg.copyCpus),
  }
  if (pkg.packageId) input.packageId = pkg.packageId
  for (const l of props.limits) {
    const v = pkg.max[l.column].trim()
    input[l.column] = v === '' ? null : Number(v)
  }
  op('package.set', input)
}
const summary = (p: PackageView) => {
  const set = props.limits.flatMap((l) => {
    const v = limitOf(p, l)
    return v === null ? [] : [`${v} ${l.label}`]
  })
  return set.length ? set.join(' · ') : 'No limits'
}
const removePackage = (p: PackageView) => op('package.remove', { packageId: p.packageId })
const inUse = (p: PackageView) => props.customers.some((c) => c.packageId === p.packageId)
</script>

<template>
  <Head title="Customers" />
  <AppLayout title="Customers">
    <div class="cr-page-header">
      <div>
        <h1 class="cr-h1">{{ mine ? reseller?.name : 'Customers' }}</h1>
        <div class="cr-page-header__meta ra-wrap-line">
          <template v-if="mine">
            Your customers and the packages that limit them. Together they stay within your
            {{ pool?.name ? `${pool.name} pool` : 'pool' }}; suspending a customer stops its sites
            until you unsuspend it.
          </template>
          <template v-else>
            Hosting customers and the packages that limit them. A customer's projects and add-ons
            count against its package; suspending a customer stops its sites until you unsuspend it.
          </template>
        </div>
      </div>
    </div>

    <CrBanner v-if="suspended" tone="critical" class="ra-gap">
      Your reseller account is suspended: {{ reseller?.suspendReason }}. Your customers' sites show
      an "unavailable" page and nothing can be changed until it is unsuspended.
    </CrBanner>

    <div class="ra-ops-grid">
      <div class="cr-stack cr-stack--loose">
        <CrCard v-if="mine && pool" :title="pool.name ? `Your pool: ${pool.name}` : 'Your pool'">
          <div class="cr-card__section cr-stack">
            <UsageRows :rows="pool.rows" />
            <p v-if="pool.overLimits.length" class="cr-text-sm ra-text-critical">
              Over your pool: {{ pool.overLimits.join(', ') }}. Customers cannot grow until you are
              back under.
            </p>
          </div>
        </CrCard>

        <CrCard title="Customers">
          <div v-if="!customers.length" class="cr-card__section">
            <CrEmptyState title="No customers yet" icon="users" center>{{
              packages.length ? 'Add one with the form.' : 'Create a package first.'
            }}</CrEmptyState>
          </div>
          <div v-else class="cr-table-wrap">
            <table class="cr-table">
              <thead>
                <tr>
                  <th>Customer</th>
                  <th v-if="showReseller">Reseller</th>
                  <th>Package</th>
                  <th>Projects</th>
                  <th>Memory</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="c in customers" :key="c.id">
                  <td>
                    <Link
                      v-if="mine"
                      route="reseller.customers.show"
                      :params="{ id: c.id }"
                      class="cr-text-strong"
                      >{{ c.name }}</Link
                    >
                    <Link
                      v-else
                      route="customers.show"
                      :params="{ id: c.id }"
                      class="cr-text-strong"
                      >{{ c.name }}</Link
                    >
                    <div v-if="c.externalRef" class="cr-text-muted cr-text-sm">
                      Billing ref <code class="cr-mono">{{ c.externalRef }}</code>
                    </div>
                  </td>
                  <td v-if="showReseller">
                    <Link
                      v-if="c.resellerId"
                      route="resellers.show"
                      :params="{ id: c.resellerId }"
                      >{{ c.reseller }}</Link
                    >
                    <span v-else class="cr-text-muted">Yours</span>
                  </td>
                  <td>{{ c.package }}</td>
                  <td>
                    {{ usedOf(c.usage.projects, maxOf(c, 'projects')) }}
                  </td>
                  <td>{{ usedOf(c.usage.memoryMb, maxOf(c, 'memoryMb')) }} MB</td>
                  <td>
                    <CrBadge v-if="c.status !== 'active'" tone="critical">{{
                      statusLabel(c.status)
                    }}</CrBadge>
                    <CrBadge v-else-if="c.overLimits.length" tone="warning">Over limits</CrBadge>
                    <CrBadge v-else tone="success">Active</CrBadge>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </CrCard>

        <CrCard title="Packages">
          <div v-if="!packages.length" class="cr-card__section">
            <CrEmptyState title="No packages yet" icon="credit-card" center
              >Create one with the form.</CrEmptyState
            >
          </div>
          <div v-else class="cr-table-wrap">
            <table class="cr-table">
              <thead>
                <tr>
                  <th>Package</th>
                  <th>Limits</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="p in packages" :key="p.packageId">
                  <td>
                    <span class="cr-text-strong">{{ p.name }}</span>
                    <div class="cr-text-muted cr-text-sm">
                      {{ p.copyMemoryMb }} MB, {{ p.copyCpus }} CPU per container
                    </div>
                  </td>
                  <td class="cr-text-sm">{{ summary(p) }}</td>
                  <td>
                    <div class="cr-inline">
                      <CrButton size="sm" variant="plain" @click="editPackage(p)">Edit</CrButton>
                      <CrButton v-if="!inUse(p)" size="sm" variant="plain" @click="removePackage(p)"
                        >Remove</CrButton
                      >
                    </div>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </CrCard>
      </div>

      <div class="cr-stack cr-stack--loose">
        <CrCard v-if="packages.length && !suspended" title="Add a customer">
          <form class="cr-card__section cr-stack" @submit.prevent="addCustomer">
            <div class="cr-field">
              <label class="cr-field__label" for="customer-name">Name</label>
              <input
                id="customer-name"
                v-model="customer.name"
                class="cr-input"
                maxlength="120"
                placeholder="e.g. Acme Ltd"
                required
              />
            </div>
            <div class="cr-field">
              <label class="cr-field__label" for="customer-package">Package</label>
              <select id="customer-package" v-model="customer.packageId" class="cr-select">
                <option value="" disabled>Choose a package</option>
                <option v-for="p in packages" :key="p.packageId" :value="p.packageId">
                  {{ p.name }}
                </option>
              </select>
            </div>
            <div class="cr-field">
              <label class="cr-field__label" for="customer-email">Contact email</label>
              <input
                id="customer-email"
                v-model="customer.email"
                type="email"
                class="cr-input"
                maxlength="254"
              />
            </div>
            <div class="cr-field">
              <label class="cr-field__label" for="customer-ref">Billing reference</label>
              <input
                id="customer-ref"
                v-model="customer.externalRef"
                class="cr-input cr-mono"
                maxlength="120"
                placeholder="Optional, e.g. WHMCS service id"
              />
            </div>
            <div>
              <CrButton type="submit" variant="primary" :disabled="!customer.packageId"
                >Add customer</CrButton
              >
            </div>
          </form>
        </CrCard>

        <CrCard
          v-if="!suspended"
          id="package-editor"
          :title="pkg.packageId ? `Edit ${pkg.name}` : 'Add a package'"
        >
          <form class="cr-card__section cr-stack" @submit.prevent="savePackage">
            <div class="cr-field">
              <label class="cr-field__label" for="package-name">Name</label>
              <input
                id="package-name"
                v-model="pkg.name"
                class="cr-input"
                maxlength="80"
                placeholder="e.g. Starter"
                required
              />
            </div>
            <div v-for="l in limits" :key="l.key" class="cr-field">
              <label class="cr-field__label" :for="`package-${l.key}`">Most {{ l.label }}</label>
              <input
                :id="`package-${l.key}`"
                v-model="pkg.max[l.column]"
                class="cr-input"
                inputmode="decimal"
                placeholder="No limit"
              />
            </div>
            <div class="cr-field">
              <label class="cr-field__label" for="package-copy-memory"
                >Memory per container (MB)</label
              >
              <input
                id="package-copy-memory"
                v-model="pkg.copyMemoryMb"
                class="cr-input"
                inputmode="numeric"
                required
              />
              <div class="cr-field__help">
                New projects and add-ons start with this limit. Memory and CPU totals count every
                running container (copies, workers, previews) at its limit.
              </div>
            </div>
            <div class="cr-field">
              <label class="cr-field__label" for="package-copy-cpus">CPUs per container</label>
              <input
                id="package-copy-cpus"
                v-model="pkg.copyCpus"
                class="cr-input"
                inputmode="decimal"
                required
              />
            </div>
            <div class="cr-inline">
              <CrButton type="submit" variant="primary">{{
                pkg.packageId ? 'Save package' : 'Add package'
              }}</CrButton>
              <CrButton
                v-if="pkg.packageId"
                variant="plain"
                @click="Object.assign(pkg, blankPackage())"
                >Cancel</CrButton
              >
            </div>
          </form>
        </CrCard>
      </div>
    </div>
  </AppLayout>
</template>
