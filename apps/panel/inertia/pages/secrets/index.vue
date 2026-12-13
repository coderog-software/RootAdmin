<script setup lang="ts">
import { computed, reactive, ref } from 'vue'
import { Head, router } from '@inertiajs/vue3'
import { Link } from '@adonisjs/inertia/vue'
import { CrBadge, CrBanner, CrButton, CrCard, CrEmptyState } from '@rootadmin/ui'
import AppLayout from '~/layouts/app_layout.vue'
import { type Json, when } from '~/operations'
import { urlFor } from '~/client'

type Use = { projectId: string; project: string; environment: string; key: string }
type SecretView = {
  id: string
  name: string
  projectId: string | null
  project: string | null
  description: string | null
  version: number
  updatedAt: string | null
  lastUsedAt: string | null
  usedBy: Use[]
}

const props = defineProps<{
  secrets: SecretView[]
  projects: { id: string; name: string }[]
  canEdit: boolean
  vault: { keyId: string; ownKey: boolean }
}>()

const op = (name: string, input: Record<string, Json>) =>
  router.post(urlFor('operations.store'), { name, input }, { preserveScroll: true })

const NAME = /^[A-Z][A-Z0-9_]{0,63}$/
const blank = () => ({
  name: '',
  projectId: '',
  value: '',
  description: '',
  replacing: false,
})
const draft = reactive(blank())
const reset = () => Object.assign(draft, blank())
const nameOk = computed(() => NAME.test(draft.name))

function replace(s: SecretView) {
  Object.assign(draft, {
    name: s.name,
    projectId: s.projectId ?? '',
    value: '',
    description: s.description ?? '',
    replacing: true,
  })
  document.getElementById('secret-editor')?.scrollIntoView({ behavior: 'smooth' })
  document.getElementById('secret-value')?.focus()
}

function save() {
  const input: Record<string, Json> = {
    name: draft.name,
    value: draft.value,
    description: draft.description.trim() || null,
  }
  if (draft.projectId) input.projectId = draft.projectId
  op('secret.set', input)
  draft.value = ''
}

const confirming = ref<string | null>(null)
function remove(s: SecretView) {
  if (confirming.value !== s.id) {
    confirming.value = s.id
    return
  }
  const input: Record<string, Json> = { name: s.name }
  if (s.projectId) input.projectId = s.projectId
  if (s.usedBy.length) input.force = true
  op('secret.remove', input)
}

const reference = (name: string) => '${secret:' + name + '}'
const copied = ref<string | null>(null)
async function copy(s: SecretView) {
  await navigator.clipboard.writeText(reference(s.name))
  copied.value = s.id
  setTimeout(() => (copied.value = null), 1500)
}

const shared = computed(() => props.secrets.filter((s) => !s.projectId))
const perProject = computed(() => props.secrets.filter((s) => s.projectId))
</script>

<template>
  <Head title="Secrets" />
  <AppLayout title="Secrets">
    <div class="cr-page-header">
      <div>
        <h1 class="cr-h1">Secrets</h1>
        <div class="cr-page-header__meta ra-wrap-line">
          Keep API keys and passwords in one place. A project uses one by setting an environment
          variable to <code class="cr-mono">{{ reference('NAME') }}</code>, filled in when it
          deploys. Values are write-only: nobody, including the copilot and AI agents, can read them
          back, and they are hidden in logs.
        </div>
      </div>
    </div>

    <div :class="canEdit ? 'ra-ops-grid' : 'cr-stack cr-stack--loose'">
      <div class="cr-stack cr-stack--loose">
        <CrCard v-if="!secrets.length">
          <div class="cr-card__section">
            <CrEmptyState title="No secrets yet" icon="key" center>{{
              canEdit ? 'Add one with the form.' : 'An admin can add them.'
            }}</CrEmptyState>
          </div>
        </CrCard>

        <template
          v-for="group in [
            { title: 'Shared with every project', list: shared },
            { title: 'For one project', list: perProject },
          ]"
          :key="group.title"
        >
          <CrCard v-if="group.list.length" :title="group.title">
            <div class="cr-table-wrap">
              <table class="cr-table">
                <thead>
                  <tr>
                    <th>Name</th>
                    <th>Used by</th>
                    <th>Changed</th>
                  </tr>
                </thead>
                <tbody>
                  <tr v-for="s in group.list" :key="s.id">
                    <td>
                      <code class="cr-mono cr-text-strong">{{ s.name }}</code>
                      <CrBadge class="ra-secret-version">v{{ s.version }}</CrBadge>
                      <div v-if="s.project" class="cr-text-muted cr-text-sm">
                        <Link route="projects.show" :params="{ id: s.projectId! }">{{
                          s.project
                        }}</Link>
                        (overrides a shared one of the same name)
                      </div>
                      <div v-if="s.description" class="cr-text-secondary cr-text-sm">
                        {{ s.description }}
                      </div>
                      <div v-if="canEdit" class="cr-inline ra-secret-actions">
                        <CrButton size="sm" variant="plain" icon="copy" @click="copy(s)">{{
                          copied === s.id ? 'Copied' : 'Copy reference'
                        }}</CrButton>
                        <CrButton size="sm" variant="plain" @click="replace(s)"
                          >Replace value</CrButton
                        >
                        <CrButton size="sm" variant="plain" @click="remove(s)">{{
                          confirming === s.id
                            ? s.usedBy.length
                              ? 'In use: click again'
                              : 'Click again'
                            : 'Remove'
                        }}</CrButton>
                      </div>
                    </td>
                    <td class="cr-text-sm">
                      <span v-if="!s.usedBy.length" class="cr-text-muted">Not used</span>
                      <div v-for="u in s.usedBy" :key="u.projectId + u.environment + u.key">
                        {{ u.project }} · {{ u.environment }} ·
                        <code class="cr-mono">{{ u.key }}</code>
                      </div>
                    </td>
                    <td class="cr-text-sm">
                      {{ when(s.updatedAt) }}
                      <div class="cr-text-muted">
                        {{ s.lastUsedAt ? `deployed ${when(s.lastUsedAt)}` : 'not deployed yet' }}
                      </div>
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
          </CrCard>
        </template>

        <CrBanner tone="info">
          Vault key <code class="cr-mono">{{ vault.keyId }}</code>
          {{
            vault.ownKey
              ? 'comes from VAULT_KEY.'
              : 'is derived from APP_KEY. Set VAULT_KEY to keep secrets apart from session keys.'
          }}
          Keep a copy of it with your backups: a restored panel cannot open secrets without it.
        </CrBanner>
      </div>

      <CrCard
        v-if="canEdit"
        id="secret-editor"
        :title="draft.replacing ? `Replace ${draft.name}` : 'Add a secret'"
      >
        <form class="cr-card__section cr-stack" @submit.prevent="save">
          <div class="cr-field">
            <label class="cr-field__label" for="secret-name">Name</label>
            <input
              id="secret-name"
              v-model="draft.name"
              class="cr-input cr-mono"
              maxlength="64"
              placeholder="e.g. MAILGUN_API_KEY"
              autocomplete="off"
              :readonly="draft.replacing"
              required
            />
            <div v-if="draft.name && !nameOk" class="cr-field__error">
              Capitals, digits and _, starting with a letter.
            </div>
          </div>
          <div class="cr-field">
            <label class="cr-field__label" for="secret-project">Project</label>
            <select
              id="secret-project"
              v-model="draft.projectId"
              class="cr-select"
              :disabled="draft.replacing"
            >
              <option value="">Shared with every project</option>
              <option v-for="p in projects" :key="p.id" :value="p.id">{{ p.name }}</option>
            </select>
            <div class="cr-field__help">
              A project secret wins over a shared one of the same name.
            </div>
          </div>
          <div class="cr-field">
            <label class="cr-field__label" for="secret-value">Value</label>
            <input
              id="secret-value"
              v-model="draft.value"
              type="password"
              class="cr-input"
              maxlength="32768"
              autocomplete="new-password"
              required
            />
            <div class="cr-field__help">
              One line. Encrypted with the vault key and never shown again.
              <template v-if="draft.replacing">
                Running deployments keep the old value until they deploy again.</template
              >
            </div>
          </div>
          <div class="cr-field">
            <label class="cr-field__label" for="secret-note">Note</label>
            <input
              id="secret-note"
              v-model="draft.description"
              class="cr-input"
              maxlength="200"
              placeholder="Optional, e.g. where it comes from"
            />
          </div>
          <div class="cr-inline">
            <CrButton type="submit" variant="primary" :disabled="!nameOk || !draft.value">{{
              draft.replacing ? 'Save new version' : 'Add secret'
            }}</CrButton>
            <CrButton v-if="draft.replacing" variant="plain" @click="reset">Cancel</CrButton>
          </div>
        </form>
      </CrCard>
    </div>
  </AppLayout>
</template>
