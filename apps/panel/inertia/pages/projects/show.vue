<script setup lang="ts">
import { computed, reactive, ref } from 'vue'
import { Head, router } from '@inertiajs/vue3'
import { Link } from '@adonisjs/inertia/vue'
import { CrBadge, CrButton, CrCard, CrEmptyState } from '@rootadmin/ui'
import AppLayout from '~/layouts/app_layout.vue'
import { urlFor } from '~/client'
import { type CatalogEntry, when } from '~/operations'
import {
  type BuildView,
  type DeploymentView,
  type ProjectView,
  deployToneOf,
  duration,
  shortSha,
  toneOf,
} from '~/builds'

const props = defineProps<{
  project: ProjectView
  builds: BuildView[]
  deployments: DeploymentView[]
  envVars: { environment: string; key: string }[]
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
const op = (name: string, input: Record<string, unknown> = {}) =>
  router.post(urlFor('operations.store'), {
    name,
    input: { projectId: props.project.id, ...input },
  })

const production = computed(() =>
  props.deployments.find((d) => d.environment === 'production' && d.status === 'active')
)
const previews = computed(() =>
  props.deployments.filter((d) => d.environment === 'preview' && d.status === 'active')
)

const settings = reactive({
  productionDomain: props.project.productionDomain ?? '',
  previewDomain: props.project.previewDomain ?? '',
  containerPort: props.project.containerPort ? String(props.project.containerPort) : '',
  autoDeploy: props.project.autoDeploy,
})
function saveSettings() {
  op('project.configure', {
    productionDomain: settings.productionDomain.trim() || null,
    previewDomain: settings.previewDomain.trim() || null,
    containerPort: settings.containerPort ? Number(settings.containerPort) : null,
    autoDeploy: settings.autoDeploy,
  })
}

const newVar = reactive({ environment: 'production', key: '', value: '' })
function addVar() {
  op('project.env.set', { ...newVar })
}
</script>

<template>
  <Head :title="project.name" />
  <AppLayout :title="project.name">
    <div class="cr-page-header">
      <div>
        <h1 class="cr-h1">{{ project.name }}</h1>
        <div class="cr-page-header__meta ra-wrap-line">
          {{ project.repoUrl }} <span class="cr-mono">@{{ project.branch }}</span> · on
          {{ project.serverName }}
          <template v-if="production?.url">
            ·
            <a :href="production.url" class="cr-link" target="_blank" rel="noopener">{{
              production.hostname
            }}</a>
          </template>
        </div>
      </div>
      <div class="cr-inline">
        <CrButton v-if="can('project.build')" variant="primary" @click="op('project.build')"
          >Build and deploy</CrButton
        >
        <CrButton v-if="can('project.delete')" variant="plain" @click="op('project.delete')"
          >Delete</CrButton
        >
      </div>
    </div>

    <div class="ra-ops-grid">
      <div class="cr-stack">
        <CrCard title="Deployments">
          <div v-if="deployments.length" class="cr-table-wrap">
            <table class="cr-table">
              <thead>
                <tr>
                  <th>Deployment</th>
                  <th>Environment</th>
                  <th>Build</th>
                  <th>URL</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="d in deployments" :key="d.id">
                  <td>
                    <CrBadge :tone="deployToneOf(d.status)" dot
                      >#{{ d.number }} {{ d.status }}</CrBadge
                    >
                    <div class="cr-text-muted">{{ when(d.createdAt) }}</div>
                    <div v-if="d.error" class="cr-text-muted ra-wrap-line">{{ d.error }}</div>
                  </td>
                  <td>
                    {{ d.environment }}
                    <div v-if="d.environment === 'preview'" class="cr-text-muted cr-mono">
                      {{ d.branch }}
                    </div>
                  </td>
                  <td>
                    <Link
                      v-if="d.buildNumber"
                      route="builds.show"
                      :params="{ id: d.buildId }"
                      class="cr-link"
                      >#{{ d.buildNumber }}</Link
                    >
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
                    <span v-else class="cr-text-muted cr-mono">127.0.0.1:{{ d.port }}</span>
                  </td>
                  <td class="is-num">
                    <CrButton
                      v-if="can('project.deploy') && d.status === 'superseded'"
                      size="sm"
                      @click="
                        op('project.deploy', { buildId: d.buildId, environment: d.environment })
                      "
                      >Roll back to this</CrButton
                    >
                    <CrButton
                      v-if="
                        can('project.undeploy') &&
                        d.status === 'active' &&
                        d.environment === 'preview'
                      "
                      size="sm"
                      variant="plain"
                      @click="op('project.undeploy', { environment: 'preview', branch: d.branch })"
                      >Stop preview</CrButton
                    >
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
          <div v-else class="cr-card__section">
            <CrEmptyState title="Not deployed yet" icon="rocket">
              Successful builds of {{ project.branch }} deploy automatically when auto-deploy is on.
            </CrEmptyState>
          </div>
        </CrCard>

        <CrCard title="Builds">
          <div v-if="builds.length" class="cr-table-wrap">
            <table class="cr-table">
              <thead>
                <tr>
                  <th>Build</th>
                  <th>Commit</th>
                  <th>Framework</th>
                  <th class="is-num">Took</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="b in builds" :key="b.id">
                  <td>
                    <Link route="builds.show" :params="{ id: b.id }" class="cr-link">
                      <CrBadge :tone="toneOf(b.status)" dot>#{{ b.number }} {{ b.status }}</CrBadge>
                    </Link>
                    <div class="cr-text-muted">
                      {{ b.trigger }} · <span class="cr-mono">{{ b.branch }}</span>
                    </div>
                  </td>
                  <td class="ra-wrap">
                    <span class="cr-mono">{{ shortSha(b.commitSha) }}</span>
                    <div class="cr-text-muted">{{ b.commitMessage ?? '' }}</div>
                  </td>
                  <td>{{ b.framework ?? '—' }}</td>
                  <td class="is-num">{{ duration(b) }}</td>
                  <td class="is-num">
                    <CrButton
                      v-if="can('project.deploy') && b.status === 'succeeded'"
                      size="sm"
                      @click="op('project.deploy', { buildId: b.id, environment: 'production' })"
                      >Deploy to production</CrButton
                    >
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
          <div v-else class="cr-card__section">
            <CrEmptyState title="No builds yet" icon="rocket">
              Push to {{ project.branch }} or press Build and deploy.
            </CrEmptyState>
          </div>
        </CrCard>
      </div>

      <div class="cr-stack">
        <CrCard title="Settings">
          <form class="cr-card__section cr-stack" @submit.prevent="saveSettings">
            <div class="cr-field">
              <label class="cr-field__label" for="set-prod">Production domain</label>
              <input
                id="set-prod"
                v-model="settings.productionDomain"
                class="cr-input"
                placeholder="app.example.com"
                :disabled="!can('project.configure')"
              />
              <div class="cr-field__help">Point its DNS at the server. HTTPS is automatic.</div>
            </div>
            <div class="cr-field">
              <label class="cr-field__label" for="set-preview">Preview domain</label>
              <input
                id="set-preview"
                v-model="settings.previewDomain"
                class="cr-input"
                placeholder="preview.example.com"
                :disabled="!can('project.configure')"
              />
              <div class="cr-field__help">
                Branches get &lt;branch&gt;.{{ settings.previewDomain || 'preview.example.com' }}.
                Needs a wildcard DNS record.
              </div>
            </div>
            <div class="cr-field">
              <label class="cr-field__label" for="set-port">Container port</label>
              <input
                id="set-port"
                v-model="settings.containerPort"
                class="cr-input"
                inputmode="numeric"
                placeholder="Auto (3000, or 8080 for static sites)"
                :disabled="!can('project.configure')"
              />
            </div>
            <label class="cr-check">
              <input
                v-model="settings.autoDeploy"
                type="checkbox"
                :disabled="!can('project.configure')"
              />
              <span>Deploy every successful build</span>
            </label>
            <div v-if="can('project.configure')">
              <CrButton type="submit">Save settings</CrButton>
            </div>
          </form>
        </CrCard>

        <CrCard title="Environment variables">
          <div class="cr-card__section cr-stack">
            <p v-if="!envVars.length" class="cr-text-secondary" style="margin: 0">
              None yet. <span class="cr-mono">PORT</span> is always set to the container port.
            </p>
            <div v-for="v in envVars" :key="v.environment + v.key" class="cr-kv">
              <span class="cr-kv__key"
                ><span class="cr-mono">{{ v.key }}</span> · {{ v.environment }}</span
              >
              <CrButton
                v-if="can('project.env.unset')"
                size="sm"
                variant="plain"
                @click="op('project.env.unset', { environment: v.environment, key: v.key })"
                >Remove</CrButton
              >
            </div>
            <form v-if="can('project.env.set')" class="cr-stack" @submit.prevent="addVar">
              <select v-model="newVar.environment" class="cr-select" aria-label="Environment">
                <option value="production">production</option>
                <option value="preview">preview</option>
              </select>
              <input
                v-model="newVar.key"
                class="cr-input cr-mono"
                placeholder="NAME"
                aria-label="Name"
                autocomplete="off"
              />
              <input
                v-model="newVar.value"
                class="cr-input"
                type="password"
                placeholder="Value (stored encrypted)"
                aria-label="Value"
                autocomplete="off"
              />
              <div><CrButton type="submit">Add variable</CrButton></div>
            </form>
          </div>
        </CrCard>

        <CrCard title="Push to deploy">
          <div class="cr-card__section cr-stack">
            <p class="cr-text-secondary" style="margin: 0">
              Add a push webhook in GitHub, GitLab or Gitea with this URL and secret (content type
              <span class="cr-mono">application/json</span>).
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

        <CrCard v-if="previews.length" title="Live previews">
          <div class="cr-card__section">
            <div v-for="p in previews" :key="p.id" class="cr-kv">
              <span class="cr-kv__key cr-mono">{{ p.branch }}</span>
              <a v-if="p.url" :href="p.url" class="cr-link" target="_blank" rel="noopener">{{
                p.hostname
              }}</a>
            </div>
          </div>
        </CrCard>
      </div>
    </div>
  </AppLayout>
</template>
