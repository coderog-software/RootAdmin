<script setup lang="ts">
import { Head } from '@inertiajs/vue3'
import { Link } from '@adonisjs/inertia/vue'
import { CrBadge, CrCard, CrEmptyState } from '@rootadmin/ui'
import AppLayout from '~/layouts/app_layout.vue'
import RunOperation from '~/components/run_operation.vue'
import { type CatalogEntry } from '~/operations'
import { type AddonView, addonTone } from '~/addons'

defineProps<{
  addons: (AddonView & { projects: number })[]
  kinds: { id: string; label: string; versions: string[] }[]
  servers: { id: string; name: string }[]
  catalog: CatalogEntry[]
}>()
</script>

<template>
  <Head title="Databases" />
  <AppLayout title="Databases">
    <div class="cr-page-header">
      <div>
        <h1 class="cr-h1">Databases</h1>
        <div class="cr-page-header__meta">
          PostgreSQL, MySQL, MariaDB, Redis, Valkey and S3 storage next to your apps. Only apps on
          the same server can reach them; connect one to a project to get its connection variables.
        </div>
      </div>
    </div>

    <div class="ra-ops-grid">
      <CrCard>
        <div v-if="addons.length" class="cr-table-wrap">
          <table class="cr-table">
            <thead>
              <tr>
                <th>Name</th>
                <th>Type</th>
                <th>Status</th>
                <th>Projects</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="a in addons" :key="a.id">
                <td>
                  <Link
                    route="databases.show"
                    :params="{ id: a.id }"
                    class="cr-link cr-text-strong"
                    >{{ a.name }}</Link
                  >
                  <div class="cr-text-muted">
                    {{ a.serverName }} · <span class="cr-mono">{{ a.host }}:{{ a.port }}</span>
                  </div>
                </td>
                <td>{{ a.kindLabel }} {{ a.version }}</td>
                <td>
                  <CrBadge :tone="addonTone(a.status)" dot>{{ a.status }}</CrBadge>
                </td>
                <td>{{ a.projects }}</td>
              </tr>
            </tbody>
          </table>
        </div>
        <div v-else class="cr-card__section">
          <CrEmptyState title="No databases yet" icon="database">
            Create a database, cache or storage bucket on one of your servers.
          </CrEmptyState>
        </div>
      </CrCard>

      <CrCard v-if="catalog.some((c) => c.name === 'addon.create')" title="New database or storage">
        <div class="cr-card__section">
          <RunOperation
            v-if="servers.length"
            :catalog="catalog.filter((c) => c.name === 'addon.create')"
            :servers="servers"
          />
          <p v-else class="cr-text-secondary" style="margin: 0">
            Enroll a server first; add-ons run on the server's agent.
          </p>
          <ul class="cr-text-muted ra-kinds">
            <li v-for="k in kinds" :key="k.id">
              <span class="cr-mono">{{ k.id }}</span> {{ k.label }}: {{ k.versions.join(', ') }}
            </li>
          </ul>
        </div>
      </CrCard>
    </div>
  </AppLayout>
</template>
