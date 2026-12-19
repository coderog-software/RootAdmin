<script setup lang="ts">
import { Head } from '@inertiajs/vue3'
import { Link } from '@adonisjs/inertia/vue'
import { CrBadge, CrCard, CrEmptyState } from '@rootadmin/ui'
import AppLayout from '~/layouts/app_layout.vue'
import RunOperation from '~/components/run_operation.vue'
import { type CatalogEntry, when } from '~/operations'
import { type BuildView, type ProjectView, shortSha, toneOf } from '~/builds'

defineProps<{
  projects: (ProjectView & { latestBuild: BuildView | null })[]
  servers: { id: string; name: string }[]
  catalog: CatalogEntry[]
}>()
</script>

<template>
  <Head title="Projects" />
  <AppLayout title="Projects">
    <div class="cr-page-header">
      <div>
        <h1 class="cr-h1">Projects</h1>
        <div class="cr-page-header__meta">
          Git repositories built and run on your servers, natively or with Docker, on every push or
          on demand.
        </div>
      </div>
    </div>

    <div class="ra-ops-grid">
      <CrCard>
        <div v-if="projects.length" class="cr-table-wrap">
          <table class="cr-table">
            <thead>
              <tr>
                <th>Project</th>
                <th>Server</th>
                <th>Latest build</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="p in projects" :key="p.id">
                <td>
                  <Link
                    route="projects.show"
                    :params="{ id: p.id }"
                    class="cr-link cr-text-strong"
                    >{{ p.name }}</Link
                  >
                  <div class="cr-text-muted ra-wrap-line">
                    <template v-if="p.app">App: {{ p.app }}</template>
                    <template v-else
                      >{{ p.repoUrl }} <span class="cr-mono">@{{ p.branch }}</span></template
                    >
                  </div>
                </td>
                <td>{{ p.serverName }}</td>
                <td>
                  <template v-if="p.latestBuild">
                    <Link route="builds.show" :params="{ id: p.latestBuild.id }" class="cr-link">
                      <CrBadge :tone="toneOf(p.latestBuild.status)" dot
                        >#{{ p.latestBuild.number }} {{ p.latestBuild.status }}</CrBadge
                      >
                    </Link>
                    <div class="cr-text-muted">
                      <span class="cr-mono">{{ shortSha(p.latestBuild.commitSha) }}</span>
                      · {{ when(p.latestBuild.createdAt) }}
                    </div>
                  </template>
                  <span v-else class="cr-text-muted">Never built</span>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
        <div v-else class="cr-card__section">
          <CrEmptyState title="No projects yet" icon="folder">
            Connect a Git repository to build it on one of your servers.
          </CrEmptyState>
        </div>
      </CrCard>

      <CrCard v-if="catalog.length" title="New project">
        <div class="cr-card__section">
          <RunOperation v-if="servers.length" :catalog="catalog" :servers="servers" />
          <p v-else class="cr-text-secondary" style="margin: 0">
            Enroll a server first; builds run on the server's agent.
          </p>
        </div>
      </CrCard>
    </div>
  </AppLayout>
</template>
