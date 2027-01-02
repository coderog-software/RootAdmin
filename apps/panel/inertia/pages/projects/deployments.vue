<script setup lang="ts">
import { Head } from '@inertiajs/vue3'
import { Link } from '@adonisjs/inertia/vue'
import { CrBadge, CrCard, CrEmptyState } from '@rootadmin/ui'
import AppLayout from '~/layouts/app_layout.vue'
import { when } from '~/operations'
import { type DeploymentView, deployToneOf } from '~/builds'

defineProps<{ deployments: (DeploymentView & { projectId: string; projectName: string })[] }>()
</script>

<template>
  <Head title="Deployments" />
  <AppLayout title="Deployments">
    <div class="cr-page-header">
      <div>
        <h1 class="cr-h1">Deployments</h1>
        <div class="cr-page-header__meta">
          Every release across your projects. Roll back from a project's page.
        </div>
      </div>
    </div>
    <CrCard>
      <div v-if="deployments.length" class="cr-table-wrap">
        <table class="cr-table">
          <thead>
            <tr>
              <th>Project</th>
              <th>Deployment</th>
              <th>Environment</th>
              <th>URL</th>
              <th>When</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="d in deployments" :key="d.id">
              <td>
                <Link
                  route="projects.show"
                  :params="{ id: d.projectId }"
                  class="cr-link cr-text-strong"
                  >{{ d.projectName }}</Link
                >
              </td>
              <td>
                <CrBadge :tone="deployToneOf(d.status)" dot>#{{ d.number }} {{ d.status }}</CrBadge>
                <div v-if="d.buildNumber" class="cr-text-muted">build #{{ d.buildNumber }}</div>
              </td>
              <td>
                {{ d.environment }}
                <div v-if="d.environment === 'preview'" class="cr-text-muted cr-mono">
                  {{ d.branch }}
                </div>
              </td>
              <td class="ra-wrap">
                <a
                  v-if="d.url && d.status === 'active'"
                  :href="d.url"
                  class="cr-link"
                  target="_blank"
                  rel="noopener"
                  >{{ d.hostname }}</a
                >
                <span v-else class="cr-text-muted">—</span>
              </td>
              <td>{{ when(d.createdAt) }}</td>
            </tr>
          </tbody>
        </table>
      </div>
      <div v-else class="cr-card__section">
        <CrEmptyState title="No deployments yet" icon="rocket">
          Deploy a project's build to see it here.
        </CrEmptyState>
      </div>
    </CrCard>
  </AppLayout>
</template>
