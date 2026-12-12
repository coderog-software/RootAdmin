<script setup lang="ts">
import { ref } from 'vue'
import { Head, router } from '@inertiajs/vue3'
import { Link } from '@adonisjs/inertia/vue'
import { CrBadge, CrButton, CrCard, CrEmptyState } from '@rootadmin/ui'
import AppLayout from '~/layouts/app_layout.vue'
import { urlFor } from '~/client'
import { type CatalogEntry, when } from '~/operations'
import { type BuildView, type ProjectView, duration, shortSha, toneOf } from '~/builds'

const props = defineProps<{
  project: ProjectView
  builds: BuildView[]
  webhook: { url: string; secret: string | null }
  catalog: CatalogEntry[]
}>()

const can = (name: string) => props.catalog.some((c) => c.name === name)
const showSecret = ref(false)
const copied = ref('')
async function copy(what: string, text: string) {
  await navigator.clipboard.writeText(text)
  copied.value = what
  setTimeout(() => (copied.value = ''), 2000)
}
const run = (name: string) =>
  router.post(urlFor('operations.store'), { name, input: { projectId: props.project.id } })
</script>

<template>
  <Head :title="project.name" />
  <AppLayout :title="project.name">
    <div class="cr-page-header">
      <div>
        <h1 class="cr-h1">{{ project.name }}</h1>
        <div class="cr-page-header__meta ra-wrap-line">
          {{ project.repoUrl }} <span class="cr-mono">@{{ project.branch }}</span> · builds on
          {{ project.serverName }}
        </div>
      </div>
      <div class="cr-inline">
        <CrButton v-if="can('project.build')" variant="primary" @click="run('project.build')"
          >Build now</CrButton
        >
        <CrButton v-if="can('project.delete')" variant="plain" @click="run('project.delete')"
          >Delete</CrButton
        >
      </div>
    </div>

    <div class="ra-ops-grid">
      <CrCard title="Builds">
        <div v-if="builds.length" class="cr-table-wrap">
          <table class="cr-table">
            <thead>
              <tr>
                <th>Build</th>
                <th>Commit</th>
                <th>Framework</th>
                <th>Started</th>
                <th class="is-num">Took</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="b in builds" :key="b.id">
                <td>
                  <Link route="builds.show" :params="{ id: b.id }" class="cr-link">
                    <CrBadge :tone="toneOf(b.status)" dot>#{{ b.number }} {{ b.status }}</CrBadge>
                  </Link>
                  <div class="cr-text-muted">{{ b.trigger }}</div>
                </td>
                <td class="ra-wrap">
                  <span class="cr-mono">{{ shortSha(b.commitSha) }}</span>
                  <div class="cr-text-muted">{{ b.commitMessage ?? '' }}</div>
                </td>
                <td>{{ b.framework ?? '—' }}</td>
                <td>{{ when(b.createdAt) }}</td>
                <td class="is-num">{{ duration(b) }}</td>
              </tr>
            </tbody>
          </table>
        </div>
        <div v-else class="cr-card__section">
          <CrEmptyState title="No builds yet" icon="rocket">
            Push to {{ project.branch }} or press Build now.
          </CrEmptyState>
        </div>
      </CrCard>

      <div class="cr-stack">
        <CrCard title="Push to build">
          <div class="cr-card__section cr-stack">
            <p class="cr-text-secondary" style="margin: 0">
              Add a push webhook in GitHub, GitLab or Gitea with this URL and secret (content type
              <span class="cr-mono">application/json</span>). Pushes to
              <span class="cr-mono">{{ project.branch }}</span> start a build.
            </p>
            <div>
              <div class="cr-field__label">Payload URL</div>
              <pre class="ra-secret">{{ webhook.url }}</pre>
              <CrButton size="sm" icon="copy" @click="copy('url', webhook.url)">{{
                copied === 'url' ? 'Copied' : 'Copy URL'
              }}</CrButton>
            </div>
            <div v-if="webhook.secret">
              <div class="cr-field__label">Secret</div>
              <pre class="ra-secret">{{ showSecret ? webhook.secret : '•'.repeat(32) }}</pre>
              <span class="cr-inline">
                <CrButton size="sm" @click="showSecret = !showSecret">{{
                  showSecret ? 'Hide' : 'Reveal'
                }}</CrButton>
                <CrButton size="sm" icon="copy" @click="copy('secret', webhook.secret)">{{
                  copied === 'secret' ? 'Copied' : 'Copy secret'
                }}</CrButton>
              </span>
            </div>
          </div>
        </CrCard>
        <CrCard title="Settings">
          <div class="cr-card__section">
            <div class="cr-kv">
              <span class="cr-kv__key">Image</span
              ><span class="cr-mono">rootadmin/{{ project.slug }}</span>
            </div>
            <div class="cr-kv">
              <span class="cr-kv__key">Root directory</span
              ><span class="cr-mono">{{ project.rootDir || '/' }}</span>
            </div>
            <div class="cr-kv">
              <span class="cr-kv__key">Repository</span
              ><span>{{ project.privateRepo ? 'Private (token stored)' : 'Public' }}</span>
            </div>
          </div>
        </CrCard>
      </div>
    </div>
  </AppLayout>
</template>
