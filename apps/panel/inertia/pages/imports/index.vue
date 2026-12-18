<script setup lang="ts">
import { computed, reactive, ref } from 'vue'
import { Head, router } from '@inertiajs/vue3'
import { CrBadge, CrBanner, CrButton, CrCard } from '@rootadmin/ui'
import AppLayout from '~/layouts/app_layout.vue'
import { urlFor } from '~/client'
import type { Json } from '~/operations'

type Found = {
  id: string
  name: string
  repoUrl: string | null
  branch: string
  rootDir: string
  framework: string | null
  domains: string[]
  variables: string[]
  hidden: string[]
  skipped: string[]
  notes: string[]
  importable: boolean
}

const props = defineProps<{
  servers: { id: string; name: string }[]
  customers: { id: string; name: string }[]
  canImport: boolean
  isAdmin: boolean
}>()

// The token lives only in this page: it is sent with each request and never stored.
const form = reactive({
  provider: 'vercel' as 'vercel' | 'netlify',
  token: '',
  teamId: '',
  serverId: props.servers[0]?.id ?? '',
  gitToken: '',
  customerId: '',
  domains: false,
  build: true,
})
const found = ref<Found[] | null>(null)
const picked = ref<string[]>([])
const busy = ref(false)
const error = ref('')

const label = computed(() => (form.provider === 'vercel' ? 'Vercel' : 'Netlify'))
const tokenHelp = computed(() =>
  form.provider === 'vercel'
    ? 'Create one under Vercel > Account settings > Tokens, scoped to the team that owns the projects.'
    : 'Create a personal access token under Netlify > User settings > Applications.'
)

function xsrf() {
  const m = document.cookie.match(/(?:^|;\s*)XSRF-TOKEN=([^;]+)/)
  return m ? decodeURIComponent(m[1]) : ''
}

async function find() {
  busy.value = true
  error.value = ''
  found.value = null
  picked.value = []
  try {
    const res = await fetch(urlFor('imports.preview'), {
      method: 'POST',
      credentials: 'same-origin',
      headers: {
        'Accept': 'application/json',
        'Content-Type': 'application/json',
        'X-Requested-With': 'XMLHttpRequest',
        'X-XSRF-TOKEN': xsrf(),
      },
      body: JSON.stringify({
        provider: form.provider,
        token: form.token.trim(),
        teamId: form.provider === 'vercel' ? form.teamId.trim() : '',
      }),
    })
    const data = await res.json().catch(() => ({}))
    if (!res.ok) throw new Error(data.error ?? `Request failed (${res.status})`)
    found.value = data.projects as Found[]
    picked.value = found.value.filter((p) => p.importable).map((p) => p.id)
  } catch (e) {
    error.value = (e as Error).message
  } finally {
    busy.value = false
  }
}

function runImport() {
  const input: Record<string, Json> = {
    provider: form.provider,
    token: form.token.trim(),
    sourceIds: picked.value,
    serverId: form.serverId,
    domains: form.domains,
    build: form.build,
  }
  if (form.provider === 'vercel' && form.teamId.trim()) input.teamId = form.teamId.trim()
  if (form.gitToken.trim()) input.gitToken = form.gitToken.trim()
  if (form.customerId) input.customerId = form.customerId
  router.post(urlFor('operations.store'), { name: 'import.run', input })
}
</script>

<template>
  <Head title="Import" />
  <AppLayout title="Import">
    <div class="cr-page-header">
      <div>
        <h1 class="cr-h1">Import</h1>
        <div class="cr-page-header__meta">
          Bring projects over from Vercel or Netlify: repository, branch, root directory and
          variables.
        </div>
      </div>
    </div>

    <CrBanner v-if="!canImport" tone="info" class="ra-gap">
      Your role cannot create projects, so you can look but not import.
    </CrBanner>

    <div class="ra-ops-grid">
      <div class="cr-stack">
        <CrCard title="1. Connect">
          <form class="cr-card__section cr-stack" @submit.prevent="find">
            <div class="cr-field">
              <label class="cr-field__label" for="imp-provider">From</label>
              <select id="imp-provider" v-model="form.provider" class="cr-select">
                <option value="vercel">Vercel</option>
                <option value="netlify">Netlify</option>
              </select>
            </div>
            <div class="cr-field">
              <label class="cr-field__label" for="imp-token">{{ label }} API token</label>
              <input
                id="imp-token"
                v-model="form.token"
                class="cr-input cr-mono"
                type="password"
                autocomplete="off"
                minlength="8"
                maxlength="500"
                required
              />
              <div class="cr-field__help">
                {{ tokenHelp }} It is used for this import only and never stored.
              </div>
            </div>
            <div v-if="form.provider === 'vercel'" class="cr-field">
              <label class="cr-field__label" for="imp-team">Team id (optional)</label>
              <input id="imp-team" v-model="form.teamId" class="cr-input cr-mono" maxlength="100" />
            </div>
            <div>
              <CrButton type="submit" variant="primary" :disabled="busy">{{
                busy ? 'Looking…' : 'Find projects'
              }}</CrButton>
            </div>
            <CrBanner v-if="error" tone="critical">{{ error }}</CrBanner>
          </form>
        </CrCard>

        <CrCard v-if="found" :title="`2. Choose (${found.length} found)`">
          <div v-if="!found.length" class="cr-card__section">
            <p class="cr-text-secondary" style="margin: 0">No projects on this account.</p>
          </div>
          <div v-for="p in found" :key="p.id" class="cr-card__section cr-stack cr-stack--tight">
            <label class="cr-check">
              <input v-model="picked" type="checkbox" :value="p.id" :disabled="!p.importable" />
              <span class="cr-text-strong">{{ p.name }}</span>
              <CrBadge v-if="p.framework" tone="info">{{ p.framework }}</CrBadge>
            </label>
            <div class="cr-text-secondary cr-text-sm ra-wrap-line">
              <template v-if="p.repoUrl"
                >{{ p.repoUrl.replace(/^https:\/\//, '') }}
                <span class="cr-mono">@{{ p.branch }}</span
                ><template v-if="p.rootDir"> /{{ p.rootDir }}</template></template
              >
              <template v-if="p.domains.length"> · {{ p.domains.join(', ') }}</template>
            </div>
            <div v-if="p.variables.length" class="cr-text-sm ra-wrap-line">
              Variables: <span class="cr-mono">{{ p.variables.join(', ') }}</span>
            </div>
            <div v-if="p.hidden.length" class="cr-text-sm ra-wrap-line">
              <CrBadge tone="attention">Set by hand</CrBadge>
              <span class="cr-mono">{{ p.hidden.join(', ') }}</span>
              <span class="cr-text-muted"> ({{ label }} keeps these values hidden)</span>
            </div>
            <ul class="cr-text-muted cr-text-sm" style="margin: 0; padding-left: 18px">
              <li v-for="n in p.notes" :key="n">{{ n }}</li>
            </ul>
          </div>
        </CrCard>
      </div>

      <CrCard title="3. Import">
        <form
          v-if="canImport && servers.length"
          class="cr-card__section cr-stack"
          @submit.prevent="runImport"
        >
          <div class="cr-field">
            <label class="cr-field__label" for="imp-server">Server</label>
            <select id="imp-server" v-model="form.serverId" class="cr-select" required>
              <option v-for="s in servers" :key="s.id" :value="s.id">{{ s.name }}</option>
            </select>
          </div>
          <div class="cr-field">
            <label class="cr-field__label" for="imp-git">Git token (private repositories)</label>
            <input
              id="imp-git"
              v-model="form.gitToken"
              class="cr-input cr-mono"
              type="password"
              autocomplete="off"
              maxlength="500"
            />
            <div class="cr-field__help">A read-only token; stored encrypted on each project.</div>
          </div>
          <div v-if="isAdmin && customers.length" class="cr-field">
            <label class="cr-field__label" for="imp-customer">Hosting customer</label>
            <select id="imp-customer" v-model="form.customerId" class="cr-select">
              <option value="">None (your own)</option>
              <option v-for="c in customers" :key="c.id" :value="c.id">{{ c.name }}</option>
            </select>
          </div>
          <label class="cr-check">
            <input v-model="form.build" type="checkbox" />
            <span>Build and deploy now</span>
          </label>
          <label class="cr-check">
            <input v-model="form.domains" type="checkbox" />
            <span>Attach their domains</span>
          </label>
          <div class="cr-field__help" style="margin-top: -6px">
            Only once their DNS points at this server; until then they keep serving from
            {{ label }}.
          </div>
          <div>
            <CrButton type="submit" variant="primary" :disabled="!picked.length"
              >Import {{ picked.length || '' }}
              {{ picked.length === 1 ? 'project' : 'projects' }}</CrButton
            >
          </div>
        </form>
        <div v-else class="cr-card__section">
          <p class="cr-text-secondary" style="margin: 0">
            {{ servers.length ? 'Ask an admin to import.' : 'Enroll a server first.' }}
          </p>
        </div>
      </CrCard>
    </div>
  </AppLayout>
</template>
