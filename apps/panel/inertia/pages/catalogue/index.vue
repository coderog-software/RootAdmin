<script setup lang="ts">
import { computed, reactive, ref } from 'vue'
import { Head, router } from '@inertiajs/vue3'
import { CrBadge, CrBanner, CrButton, CrCard } from '@rootadmin/ui'
import AppLayout from '~/layouts/app_layout.vue'
import { urlFor } from '~/client'
import type { Json } from '~/operations'

type TemplateView = {
  id: string
  name: string
  description: string
  category: string
  mark: string
  repoUrl: string
  branch: string
  rootDir: string
  healthPath: string | null
  addons: string[]
  variables: string[]
  docsUrl: string
}

const props = defineProps<{
  templates: TemplateView[]
  servers: { id: string; name: string }[]
  customers: { id: string; name: string }[]
  canDeploy: boolean
  isAdmin: boolean
}>()

const ADDON_LABELS: Record<string, string> = {
  postgres: 'PostgreSQL',
  mysql: 'MySQL',
  mariadb: 'MariaDB',
  redis: 'Redis',
  valkey: 'Valkey',
  s3: 'S3 storage',
}
// A fixed palette for the tile marks: identity only, no meaning.
const MARK_COLORS = ['#4f46e5', '#0f766e', '#b45309', '#be123c', '#1d4ed8', '#6d28d9', '#15803d']

const categories = computed(() => {
  const order: string[] = []
  for (const t of props.templates) if (!order.includes(t.category)) order.push(t.category)
  return order.map((c) => ({ name: c, items: props.templates.filter((t) => t.category === c) }))
})
const colorOf = (t: TemplateView) => MARK_COLORS[props.templates.indexOf(t) % MARK_COLORS.length]
const addonsOf = (t: TemplateView) => t.addons.map((a) => ADDON_LABELS[a] ?? a).join(', ')
const sourceOf = (t: TemplateView) =>
  `${t.repoUrl.replace(/^https:\/\//, '')}@${t.branch}${t.rootDir ? ` /${t.rootDir}` : ''}`

const selected = ref<TemplateView | null>(null)
const draft = reactive({ name: '', serverId: props.servers[0]?.id ?? '', customerId: '' })

function pick(t: TemplateView) {
  selected.value = t
  draft.name = t.name
}

function deploy() {
  if (!selected.value) return
  const input: Record<string, Json> = {
    templateId: selected.value.id,
    name: draft.name.trim(),
    serverId: draft.serverId,
  }
  if (draft.customerId) input.customerId = draft.customerId
  router.post(urlFor('operations.store'), { name: 'template.deploy', input })
}
</script>

<template>
  <Head title="Catalogue" />
  <AppLayout title="Catalogue">
    <div class="cr-page-header">
      <div>
        <h1 class="cr-h1">Catalogue</h1>
        <div class="cr-page-header__meta">
          Starters and frameworks you can deploy in one step, with their databases set up.
        </div>
      </div>
    </div>

    <CrBanner v-if="!servers.length" tone="info" class="ra-gap">
      Enroll a server first: templates build and run on a server's agent.
    </CrBanner>

    <div class="ra-ops-grid">
      <div class="cr-stack">
        <section v-for="c in categories" :key="c.name" class="cr-stack">
          <h2 class="cr-h3">{{ c.name }}</h2>
          <div class="cr-tile-grid">
            <button
              v-for="t in c.items"
              :key="t.id"
              type="button"
              :class="['cr-tile', selected?.id === t.id && 'is-selected']"
              :aria-pressed="selected?.id === t.id"
              @click="pick(t)"
            >
              <span class="cr-tile__logo" :style="{ background: colorOf(t) }">{{ t.mark }}</span>
              {{ t.name }}
              <span v-if="t.addons.length" class="cr-tile__meta">{{ addonsOf(t) }}</span>
            </button>
          </div>
        </section>
      </div>

      <CrCard :title="selected ? `Deploy ${selected.name}` : 'Deploy a template'">
        <div v-if="!selected" class="cr-card__section">
          <p class="cr-text-secondary" style="margin: 0">Pick a template to see what it creates.</p>
        </div>
        <template v-else>
          <div class="cr-card__section cr-stack">
            <p style="margin: 0">{{ selected.description }}</p>
            <dl class="ra-kv">
              <dt>Code</dt>
              <dd class="cr-mono ra-wrap-line">{{ sourceOf(selected) }}</dd>
              <dt>Add-ons</dt>
              <dd>
                <template v-if="selected.addons.length">
                  <CrBadge v-for="a in selected.addons" :key="a" tone="info">{{
                    ADDON_LABELS[a] ?? a
                  }}</CrBadge>
                </template>
                <span v-else class="cr-text-muted">None</span>
              </dd>
              <dt>Variables</dt>
              <dd>
                <span v-if="selected.variables.length" class="cr-mono ra-wrap-line">{{
                  selected.variables.join(', ')
                }}</span>
                <span v-else class="cr-text-muted">None</span>
              </dd>
              <dt>Docs</dt>
              <dd>
                <a
                  :href="selected.docsUrl"
                  class="cr-link"
                  target="_blank"
                  rel="noopener noreferrer"
                  >{{ selected.docsUrl.replace(/^https:\/\//, '') }}</a
                >
              </dd>
            </dl>
            <p class="cr-text-muted cr-text-sm" style="margin: 0">
              The project follows this code. To change it, fork it and point the project at your
              copy.
            </p>
          </div>
          <form
            v-if="canDeploy && servers.length"
            class="cr-card__section cr-stack"
            @submit.prevent="deploy"
          >
            <div class="cr-field">
              <label class="cr-field__label" for="tpl-name">Project name</label>
              <input
                id="tpl-name"
                v-model="draft.name"
                class="cr-input"
                minlength="2"
                maxlength="80"
                required
              />
            </div>
            <div class="cr-field">
              <label class="cr-field__label" for="tpl-server">Server</label>
              <select id="tpl-server" v-model="draft.serverId" class="cr-select" required>
                <option v-for="s in servers" :key="s.id" :value="s.id">{{ s.name }}</option>
              </select>
            </div>
            <div v-if="isAdmin && customers.length" class="cr-field">
              <label class="cr-field__label" for="tpl-customer">Hosting customer</label>
              <select id="tpl-customer" v-model="draft.customerId" class="cr-select">
                <option value="">None (your own)</option>
                <option v-for="c in customers" :key="c.id" :value="c.id">{{ c.name }}</option>
              </select>
            </div>
            <div>
              <CrButton type="submit" variant="primary">Deploy</CrButton>
            </div>
          </form>
        </template>
      </CrCard>
    </div>
  </AppLayout>
</template>
