<script setup lang="ts">
import { computed, reactive, ref } from 'vue'
import { Head, router } from '@inertiajs/vue3'
import { Link } from '@adonisjs/inertia/vue'
import { CrBadge, CrBanner, CrButton, CrCard, CrEmptyState } from '@rootadmin/ui'
import AppLayout from '~/layouts/app_layout.vue'
import PeopleCard from '~/components/people_card.vue'
import UsageRows from '~/components/usage_rows.vue'
import { urlFor } from '~/client'
import { type Json, when } from '~/operations'
import {
  type Area,
  type CustomerView,
  type Limit,
  type PackageView,
  limitOf,
  statusLabel,
} from '~/customers'

const props = defineProps<{
  area: Area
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
  servers: { id: string; name: string }[]
  people: {
    id: number
    email: string
    fullName: string | null
    disabled: boolean
    lastLoginAt: string | null
  }[]
  invites: { id: number; email: string; expiresAt: string | null }[]
}>()

const op = (name: string, input: Record<string, Json>) =>
  router.post(urlFor('operations.store'), { name, input })

const pkg = computed(() => props.packages.find((p) => p.packageId === props.customer.packageId))
const rows = computed(() =>
  props.limits.map((l) => ({
    key: l.key,
    label: l.label,
    used: props.customer.usage[l.key],
    max: limitOf(pkg.value, l),
  }))
)
// A reseller's people (M17 part 3) manage the customer, not its projects.
const mine = computed(() => props.area === 'reseller')
const inviteUrl = computed(() =>
  mine.value
    ? urlFor('reseller.customers.invite', { id: props.customer.id })
    : urlFor('customers.invite', { id: props.customer.id })
)
const toggleUrl = (id: number) =>
  mine.value ? urlFor('reseller.people.toggle', { id }) : urlFor('settings.team.toggle', { id })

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
// A reseller creates its customers' projects on the servers its provider assigned (M17 part 3).
const draft = reactive({
  name: '',
  repoUrl: '',
  branch: 'main',
  serverId: '',
  rootDir: '',
  gitToken: '',
})
function createProject() {
  const input: Record<string, Json> = {
    customerId: props.customer.id,
    name: draft.name.trim(),
    repoUrl: draft.repoUrl.trim(),
    branch: draft.branch.trim(),
    serverId: draft.serverId || props.servers[0]?.id,
  }
  if (draft.rootDir.trim()) input.rootDir = draft.rootDir.trim()
  if (draft.gitToken.trim()) input.gitToken = draft.gitToken.trim()
  op('project.create', input)
}
const assign = ref('')
const suspended = computed(() => props.customer.status !== 'active')
</script>

<template>
  <Head :title="customer.name" />
  <AppLayout :title="customer.name">
    <div class="cr-page-header">
      <div>
        <Link v-if="mine" route="reseller.index" class="cr-text-muted cr-text-sm"
          >← Your customers</Link
        >
        <Link v-else route="customers.index" class="cr-text-muted cr-text-sm">← Customers</Link>
        <h1 class="cr-h1">
          {{ customer.name }}
          <CrBadge v-if="suspended" tone="critical">{{ statusLabel(customer.status) }}</CrBadge>
          <CrBadge v-else tone="success">Active</CrBadge>
        </h1>
        <div class="cr-page-header__meta">
          {{ customer.package }} package
          <template v-if="customer.externalRef">
            · billing ref <code class="cr-mono">{{ customer.externalRef }}</code></template
          >
          <template v-if="customer.email"> · {{ customer.email }}</template>
          <template v-if="!mine && customer.resellerId">
            · reseller
            <Link route="resellers.show" :params="{ id: customer.resellerId }">{{
              customer.reseller
            }}</Link></template
          >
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
            <UsageRows :rows="rows" />
            <p v-if="customer.overLimits.length" class="cr-text-sm ra-text-critical">
              Over its package: {{ customer.overLimits.join(', ') }}. Nothing new can be added until
              it is back under.
            </p>
          </div>
        </CrCard>

        <CrCard v-if="!mine" title="Isolation">
          <div class="cr-card__section cr-stack">
            <p class="cr-text-secondary" style="margin: 0">
              <template v-if="customer.isolation === 'container'">
                In containers: every project builds and runs in Docker, on a private network only
                this customer's containers and add-ons share.
              </template>
              <template v-else>
                Native: each project runs as its own Linux user. No Docker needed.
              </template>
              Either way, everything of this customer shares one cap on memory, CPU and processes
              from its package.
            </p>
            <div class="cr-inline">
              <CrButton
                v-if="customer.isolation !== 'container'"
                size="sm"
                @click="
                  op('customer.isolation.set', { customerId: customer.id, isolation: 'container' })
                "
                >Use containers</CrButton
              >
              <CrButton
                v-else
                size="sm"
                @click="
                  op('customer.isolation.set', { customerId: customer.id, isolation: 'native' })
                "
                >Use native</CrButton
              >
              <span class="cr-text-sm cr-text-muted">Applies on each project's next deploy.</span>
            </div>
          </div>
        </CrCard>

        <CrCard title="Projects">
          <div v-if="!projects.length" class="cr-card__section">
            <CrEmptyState title="No projects" icon="folder" center>{{
              mine
                ? servers.length
                  ? 'Add one with the form below.'
                  : 'Your provider has not given you a server for projects yet.'
                : "Add one below, or create a project with this customer's id."
            }}</CrEmptyState>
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
                    <Link v-if="mine" route="reseller.projects.show" :params="{ id: p.id }">{{
                      p.name
                    }}</Link>
                    <Link v-else route="projects.show" :params="{ id: p.id }">{{ p.name }}</Link>
                  </td>
                  <td>{{ p.replicas }}</td>
                  <td>{{ p.memoryMb ?? '—' }} MB, {{ p.cpus ?? '—' }} CPU</td>
                  <td>
                    <CrButton
                      v-if="!suspended && !mine"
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
            v-if="unassigned.length && !suspended && !mine"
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

        <CrCard v-if="mine && servers.length && !suspended" title="Add a project">
          <form class="cr-card__section cr-stack" @submit.prevent="createProject">
            <div class="cr-field">
              <label class="cr-field__label" for="project-name">Name</label>
              <input
                id="project-name"
                v-model="draft.name"
                class="cr-input"
                minlength="2"
                maxlength="80"
                required
              />
            </div>
            <div class="cr-field">
              <label class="cr-field__label" for="project-repo">Repository</label>
              <input
                id="project-repo"
                v-model="draft.repoUrl"
                class="cr-input cr-mono"
                maxlength="300"
                placeholder="https://github.com/acme/web.git"
                required
              />
            </div>
            <div class="cr-field">
              <label class="cr-field__label" for="project-branch">Branch</label>
              <input id="project-branch" v-model="draft.branch" class="cr-input cr-mono" required />
            </div>
            <div v-if="servers.length > 1" class="cr-field">
              <label class="cr-field__label" for="project-server">Server</label>
              <select id="project-server" v-model="draft.serverId" class="cr-select" required>
                <option v-for="s in servers" :key="s.id" :value="s.id">{{ s.name }}</option>
              </select>
            </div>
            <div class="cr-field">
              <label class="cr-field__label" for="project-root">Root directory</label>
              <input
                id="project-root"
                v-model="draft.rootDir"
                class="cr-input cr-mono"
                placeholder="Optional"
              />
            </div>
            <div class="cr-field">
              <label class="cr-field__label" for="project-token">Access token</label>
              <input
                id="project-token"
                v-model="draft.gitToken"
                type="password"
                class="cr-input"
                autocomplete="off"
                placeholder="Only for private repositories"
              />
            </div>
            <div>
              <CrButton type="submit" variant="primary">Create project</CrButton>
            </div>
          </form>
        </CrCard>

        <PeopleCard
          title="Portal access"
          :people="people"
          :invites="invites"
          :invite-url="inviteUrl"
          :toggle-url="toggleUrl"
          placeholder="name@customer.example"
        >
          <p class="cr-text-sm cr-text-secondary">
            People you invite sign in to a portal that shows only this customer's projects. They can
            build, deploy, scale, set environment variables and read logs; domains, servers and new
            projects stay with {{ mine ? 'your provider' : 'you' }}.
          </p>
        </PeopleCard>

        <CrCard v-if="addons.length" title="Add-ons">
          <div class="cr-table-wrap">
            <table class="cr-table">
              <tbody>
                <tr v-for="a in addons" :key="a.id">
                  <td>
                    <span v-if="mine">{{ a.name }}</span>
                    <Link v-else route="databases.show" :params="{ id: a.id }">{{ a.name }}</Link>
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
