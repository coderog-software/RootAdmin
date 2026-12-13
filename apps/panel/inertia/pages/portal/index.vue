<script setup lang="ts">
import { Head } from '@inertiajs/vue3'
import { Link } from '@adonisjs/inertia/vue'
import { CrBadge, CrBanner, CrCard, CrEmptyState } from '@rootadmin/ui'
import AppLayout from '~/layouts/app_layout.vue'
import { usedOf } from '~/customers'

defineProps<{
  customer: { name: string; status: string; suspendReason: string | null; package: string }
  usage: { label: string; used: number; max: number | null }[]
  overLimits: string[]
  projects: {
    id: string
    name: string
    domain: string | null
    live: { number: number; sleeping: boolean } | null
  }[]
  addons: { id: string; name: string; kind: string; status: string }[]
}>()

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)
</script>

<template>
  <Head title="Your projects" />
  <AppLayout title="Your projects">
    <div class="cr-page-header">
      <div>
        <h1 class="cr-h1">{{ customer.name }}</h1>
        <div class="cr-page-header__meta">{{ customer.package }} package</div>
      </div>
    </div>

    <CrBanner v-if="customer.status === 'suspended'" tone="critical" class="ra-gap">
      Your account is suspended{{ customer.suspendReason ? `: ${customer.suspendReason}` : '' }}.
      Your sites are offline and changes are paused. Contact your provider.
    </CrBanner>

    <div class="ra-ops-grid">
      <CrCard title="Projects">
        <div v-if="!projects.length" class="cr-card__section">
          <CrEmptyState title="No projects yet" icon="folder" center
            >Your provider sets up projects for you.</CrEmptyState
          >
        </div>
        <div v-else class="cr-table-wrap">
          <table class="cr-table">
            <thead>
              <tr>
                <th>Project</th>
                <th>Domain</th>
                <th>Production</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="p in projects" :key="p.id">
                <td>
                  <Link
                    route="portal.projects.show"
                    :params="{ id: p.id }"
                    class="cr-text-strong"
                    >{{ p.name }}</Link
                  >
                </td>
                <td>
                  <span v-if="p.domain" class="cr-mono">{{ p.domain }}</span>
                  <span v-else class="cr-text-muted">None</span>
                </td>
                <td>
                  <CrBadge v-if="!p.live">Not deployed</CrBadge>
                  <CrBadge v-else-if="p.live.sleeping" tone="info">Asleep</CrBadge>
                  <CrBadge v-else tone="success">Live · #{{ p.live.number }}</CrBadge>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </CrCard>

      <div class="cr-stack cr-stack--loose">
        <CrCard title="Your package">
          <div class="cr-card__section cr-stack">
            <div v-for="u in usage" :key="u.label" class="cr-inline ra-spread">
              <span>{{ cap(u.label) }}</span>
              <span class="cr-text-secondary">{{ usedOf(u.used, u.max) }}</span>
            </div>
            <p v-if="overLimits.length" class="cr-text-sm ra-text-critical">
              Over your package: {{ overLimits.join(', ') }}.
            </p>
          </div>
        </CrCard>
        <CrCard v-if="addons.length" title="Databases and storage">
          <div class="cr-card__section cr-stack">
            <div v-for="a in addons" :key="a.id" class="cr-inline ra-spread">
              <span
                >{{ a.name }} <span class="cr-text-muted">· {{ a.kind }}</span></span
              >
              <CrBadge :tone="a.status === 'running' ? 'success' : 'warning'">{{
                a.status
              }}</CrBadge>
            </div>
          </div>
        </CrCard>
      </div>
    </div>
  </AppLayout>
</template>
