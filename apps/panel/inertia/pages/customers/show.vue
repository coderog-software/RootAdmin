<script setup lang="ts">
import { computed, reactive, ref } from 'vue'
import { Head, router } from '@inertiajs/vue3'
import { Link } from '@adonisjs/inertia/vue'
import { CrBadge, CrBanner, CrButton, CrCard, CrEmptyState } from '@rootadmin/ui'
import AppLayout from '~/layouts/app_layout.vue'
import { urlFor } from '~/client'
import { type Json, when } from '~/operations'
import { type CustomerView, type Limit, type PackageView, limitOf, usedOf } from '~/customers'

const props = defineProps<{
  customer: CustomerView
  packages: PackageView[]
  limits: Limit[]
  projects: {
    id: string
    name: string
    replicas: number
    memoryMb: number | null
    cpus: number | null
  }[]
  addons: { id: string; name: string; kind: string; memoryMb: number | null }[]
  unassigned: { id: string; name: string }[]
}>()

const op = (name: string, input: Record<string, Json>) =>
  router.post(urlFor('operations.store'), { name, input })

const pkg = computed(() => props.packages.find((p) => p.packageId === props.customer.packageId))
const rows = computed(() =>
  props.limits.map((l) => {
    const used = props.customer.usage[l.key]
    const max = limitOf(pkg.value, l)
    const share = max ? Math.min(100, Math.round((used / max) * 100)) : max === 0 && used ? 100 : 0
    return { ...l, used, max, share, over: max !== null && used > max }
  })
)

const edit = reactive({
  name: props.customer.name,
  packageId: props.customer.packageId,
  email: props.customer.email ?? '',
  externalRef: props.customer.externalRef ?? '',
  notes: props.customer.notes ?? '',
})
function save() {
  op('customer.set', {
    customerId: props.customer.id,
    name: edit.name.trim(),
    packageId: edit.packageId,
    email: edit.email.trim() || null,
    externalRef: edit.externalRef.trim() || null,
    notes: edit.notes.trim() || null,
  })
}

const suspend = reactive({ reason: '', asking: false })
const assign = ref('')
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)
const suspended = computed(() => props.customer.status === 'suspended')
</script>

<template>
  <Head :title="customer.name" />
  <AppLayout :title="customer.name">
    <div class="cr-page-header">
      <div>
        <Link route="customers.index" class="cr-text-muted cr-text-sm">← Customers</Link>
        <h1 class="cr-h1">
          {{ customer.name }}
          <CrBadge v-if="suspended" tone="critical">Suspended</CrBadge>
          <CrBadge v-else tone="success">Active</CrBadge>
        </h1>
        <div class="cr-page-header__meta">
          {{ customer.package }} package
          <template v-if="customer.externalRef">
            · billing ref <code class="cr-mono">{{ customer.externalRef }}</code></template
          >
          <template v-if="customer.email"> · {{ customer.email }}</template>
        </div>
      </div>
      <div class="cr-page-header__actions">
        <CrButton
          v-if="suspended"
          variant="primary"
          @click="op('customer.unsuspend', { customerId: customer.id })"
          >Unsuspend</CrButton
        >
        <CrButton v-else-if="!suspend.asking" variant="critical" @click="suspend.asking = true"
          >Suspend</CrButton
        >
      </div>
    </div>

    <CrBanner v-if="suspended" tone="critical" class="ra-gap">
      Suspended {{ when(customer.suspendedAt) }}: {{ customer.suspendReason }}. Its sites show an
      "unavailable" page, and builds, deploys and cron jobs wait until you unsuspend it. Data and
      add-ons are kept.
    </CrBanner>

    <CrCard v-if="suspend.asking && !suspended" title="Suspend this customer" class="ra-gap">
      <form
        class="cr-card__section cr-stack"
        @submit.prevent="
          op('customer.suspend', { customerId: customer.id, reason: suspend.reason.trim() })
        "
      >
        <p class="cr-text-secondary">
          Every container of its {{ projects.length }} projects stops and visitors see an
          "unavailable" page. Add-ons keep running.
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
        <CrCard title="Usage">
          <div class="cr-card__section cr-stack">
            <div v-for="r in rows" :key="r.key" class="cr-stack ra-usage-row">
              <div class="cr-inline ra-spread">
                <span>{{ cap(r.label) }}</span>
                <span :class="r.over ? 'ra-text-critical' : 'cr-text-secondary'"
                  >{{ usedOf(r.used, r.max) }}{{ r.max === null ? ' (no limit)' : '' }}</span
                >
              </div>
              <div
                v-if="r.max !== null"
                class="cr-progress"
                :class="r.over ? 'ra-progress--over' : 'cr-progress--brand'"
              >
                <div class="cr-progress__bar" :style="{ '--value': `${r.share}%` }"></div>
              </div>
            </div>
            <p v-if="customer.overLimits.length" class="cr-text-sm ra-text-critical">
              Over its package: {{ customer.overLimits.join(', ') }}. Nothing new can be added until
              it is back under.
            </p>
          </div>
        </CrCard>

        <CrCard title="Projects">
          <div v-if="!projects.length" class="cr-card__section">
            <CrEmptyState title="No projects" icon="folder" center
              >Add one below, or create a project with this customer's id.</CrEmptyState
            >
          </div>
          <div v-else class="cr-table-wrap">
            <table class="cr-table">
              <thead>
                <tr>
                  <th>Project</th>
                  <th>Copies</th>
                  <th>Limits per container</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="p in projects" :key="p.id">
                  <td>
                    <Link route="projects.show" :params="{ id: p.id }">{{ p.name }}</Link>
                  </td>
                  <td>{{ p.replicas }}</td>
                  <td>{{ p.memoryMb ?? '—' }} MB, {{ p.cpus ?? '—' }} CPU</td>
                  <td>
                    <CrButton
                      v-if="!suspended"
                      size="sm"
                      variant="plain"
                      @click="op('project.customer.set', { projectId: p.id, customerId: null })"
                      >Take out</CrButton
                    >
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
          <form
            v-if="unassigned.length && !suspended"
            class="cr-card__section cr-inline"
            @submit.prevent="
              op('project.customer.set', { projectId: assign, customerId: customer.id })
            "
          >
            <select v-model="assign" class="cr-select" aria-label="Project to add">
              <option value="" disabled>Add a project…</option>
              <option v-for="p in unassigned" :key="p.id" :value="p.id">{{ p.name }}</option>
            </select>
            <CrButton type="submit" :disabled="!assign">Add</CrButton>
          </form>
        </CrCard>

        <CrCard v-if="addons.length" title="Add-ons">
          <div class="cr-table-wrap">
            <table class="cr-table">
              <tbody>
                <tr v-for="a in addons" :key="a.id">
                  <td>
                    <Link route="databases.show" :params="{ id: a.id }">{{ a.name }}</Link>
                  </td>
                  <td>{{ a.kind }}</td>
                  <td>{{ a.memoryMb ?? '—' }} MB</td>
                </tr>
              </tbody>
            </table>
          </div>
        </CrCard>
      </div>

      <CrCard title="Details">
        <form class="cr-card__section cr-stack" @submit.prevent="save">
          <div class="cr-field">
            <label class="cr-field__label" for="edit-name">Name</label>
            <input id="edit-name" v-model="edit.name" class="cr-input" maxlength="120" required />
          </div>
          <div class="cr-field">
            <label class="cr-field__label" for="edit-package">Package</label>
            <select id="edit-package" v-model="edit.packageId" class="cr-select">
              <option v-for="p in packages" :key="p.packageId" :value="p.packageId">
                {{ p.name }}
              </option>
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
            <textarea id="edit-notes" v-model="edit.notes" class="cr-textarea" rows="3"></textarea>
          </div>
          <div class="cr-inline">
            <CrButton type="submit" variant="primary">Save</CrButton>
            <CrButton
              v-if="!projects.length && !addons.length"
              variant="plain"
              @click="op('customer.remove', { customerId: customer.id })"
              >Remove customer</CrButton
            >
          </div>
          <p class="cr-text-sm cr-text-muted">
            Customer id <code class="cr-mono">{{ customer.id }}</code>
          </p>
        </form>
      </CrCard>
    </div>
  </AppLayout>
</template>
