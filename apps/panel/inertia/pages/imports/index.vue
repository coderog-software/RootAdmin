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
  canImportCpanel: boolean
  canFetchCpanel: boolean
  canFetchUrl: boolean
  maxUploadMb: number
  isAdmin: boolean
}>()

type CpanelSite = {
  domain: string
  docRoot: string
  aliases: string[]
  wordpress: boolean
  dbName: string | null
}
type CpanelUpload = {
  importId: string
  fileName: string
  size: number
  summary: {
    user: string | null
    mainDomain: string | null
    sites: CpanelSite[]
    databases: { dump: string; name: string; size: number }[]
  }
}
type SitePick = { on: boolean; name: string; database: string }

// The token lives only in this page: it is sent with each request and never stored.
const form = reactive({
  provider: 'vercel' as 'vercel' | 'netlify' | 'cpanel' | 'cpanel-api' | 'cpanel-url',
  cpUrl: '',
  cpHost: '',
  cpPort: '2083',
  cpUser: '',
  cpToken: '',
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

const label = computed(() =>
  form.provider === 'vercel' ? 'Vercel' : form.provider === 'netlify' ? 'Netlify' : 'cPanel'
)
const isCpanel = computed(() => form.provider.startsWith('cpanel'))

// cPanel: the backup file is uploaded once; the sites in it are picked below.
const backup = ref<File | null>(null)
const uploaded = ref<CpanelUpload | null>(null)
const progress = ref(0)
const picks = ref<Record<string, SitePick>>({})
const mb = (n: number) => `${Math.max(1, Math.round(n / 1024 / 1024))} MB`
const chosenSites = computed(() =>
  uploaded.value ? uploaded.value.summary.sites.filter((s) => picks.value[s.docRoot]?.on) : []
)

function pickFile(event: Event) {
  backup.value = (event.target as HTMLInputElement).files?.[0] ?? null
  error.value = ''
}

function upload() {
  const file = backup.value
  if (!file) return
  if (file.size > props.maxUploadMb * 1024 * 1024) {
    error.value = `The backup is larger than ${props.maxUploadMb} MB`
    return
  }
  busy.value = true
  error.value = ''
  uploaded.value = null
  progress.value = 0
  const xhr = new XMLHttpRequest()
  xhr.open('POST', urlFor('imports.cpanel'))
  xhr.setRequestHeader('Content-Type', 'application/octet-stream')
  xhr.setRequestHeader('Accept', 'application/json')
  xhr.setRequestHeader('X-Requested-With', 'XMLHttpRequest')
  xhr.setRequestHeader('X-XSRF-TOKEN', xsrf())
  xhr.setRequestHeader('X-File-Name', encodeURIComponent(file.name))
  xhr.upload.onprogress = (e) => {
    if (e.lengthComputable) progress.value = Math.round((e.loaded / e.total) * 100)
  }
  xhr.onload = () => {
    busy.value = false
    let data: any = {}
    try {
      data = JSON.parse(xhr.responseText)
    } catch {}
    if (xhr.status !== 200) {
      error.value = data.error ?? `Upload failed (${xhr.status})`
      return
    }
    chooseFrom(data as CpanelUpload)
  }
  xhr.onerror = () => {
    busy.value = false
    error.value = 'The upload was interrupted'
  }
  xhr.send(file)
}

function chooseFrom(data: CpanelUpload) {
  uploaded.value = data
  const dumps = data.summary.databases
  picks.value = Object.fromEntries(
    data.summary.sites.map((s) => [
      s.docRoot,
      {
        on: true,
        name: s.domain.endsWith('.invalid') ? 'Site' : s.domain,
        database: dumps.find((d) => d.name === s.dbName)?.dump ?? '',
      },
    ])
  )
}

// cPanel with a token: cPanel makes the backup (minutes), the panel fetches it.
const fetchState = ref('')

async function jsonCall(url: string, init: RequestInit = {}) {
  const res = await fetch(url, {
    credentials: 'same-origin',
    ...init,
    headers: {
      'Accept': 'application/json',
      'Content-Type': 'application/json',
      'X-Requested-With': 'XMLHttpRequest',
      'X-XSRF-TOKEN': xsrf(),
    },
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(data.error ?? `Request failed (${res.status})`)
  return data
}

async function fetchBackup() {
  const byLink = form.provider === 'cpanel-url'
  busy.value = true
  error.value = ''
  uploaded.value = null
  fetchState.value = byLink ? 'Starting the download…' : 'Asking cPanel for a full backup…'
  try {
    const started = byLink
      ? await jsonCall(urlFor('imports.cpanel.url'), {
          method: 'POST',
          body: JSON.stringify({ url: form.cpUrl.trim() }),
        })
      : await jsonCall(urlFor('imports.cpanel.fetch'), {
          method: 'POST',
          body: JSON.stringify({
            host: form.cpHost.trim(),
            port: form.cpPort.trim(),
            user: form.cpUser.trim(),
            token: form.cpToken.trim(),
          }),
        })
    form.cpToken = ''
    fetchState.value = byLink
      ? 'Downloading the backup from the link. A big backup takes a few minutes.'
      : 'cPanel is making the backup. This can take several minutes for a big account.'
    for (;;) {
      await new Promise((r) => setTimeout(r, 5000))
      const s = await jsonCall(
        urlFor('imports.cpanel.fetch.status', { id: started.operationId as string })
      )
      if (s.status === 'done') {
        chooseFrom(s.upload as CpanelUpload)
        break
      }
      if (s.status === 'failed') throw new Error(s.error)
    }
  } catch (e) {
    error.value = (e as Error).message
  } finally {
    busy.value = false
    fetchState.value = ''
  }
}

function importCpanel() {
  if (!uploaded.value) return
  const sites = chosenSites.value.map((s) => {
    const p = picks.value[s.docRoot]
    const site: Record<string, Json> = { docRoot: s.docRoot, name: p.name.trim() }
    if (!s.domain.endsWith('.invalid')) site.domain = s.domain
    if (p.database) site.database = p.database
    return site
  })
  const input: Record<string, Json> = {
    importId: uploaded.value.importId,
    serverId: form.serverId,
    domains: form.domains,
    sites,
  }
  if (form.customerId) input.customerId = form.customerId
  router.post(urlFor('operations.store'), { name: 'cpanel.import', input })
}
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
          Bring projects over from Vercel or Netlify (repository, branch and variables), or sites
          from a cPanel backup (files and MySQL databases).
        </div>
      </div>
    </div>

    <CrBanner v-if="!canImport" tone="info" class="ra-gap">
      Your role cannot create projects, so you can look but not import.
    </CrBanner>

    <div class="ra-ops-grid">
      <div class="cr-stack">
        <CrCard title="1. Connect">
          <form
            class="cr-card__section cr-stack"
            @submit.prevent="
              form.provider === 'cpanel'
                ? upload()
                : form.provider === 'cpanel-api' || form.provider === 'cpanel-url'
                  ? fetchBackup()
                  : find()
            "
          >
            <div class="cr-field">
              <label class="cr-field__label" for="imp-provider">From</label>
              <select id="imp-provider" v-model="form.provider" class="cr-select">
                <option value="vercel">Vercel</option>
                <option value="netlify">Netlify</option>
                <option value="cpanel">cPanel backup file</option>
                <option value="cpanel-api">cPanel account (API token)</option>
                <option value="cpanel-url">cPanel backup from a link</option>
              </select>
            </div>
            <template v-if="form.provider === 'cpanel'">
              <div class="cr-field">
                <label class="cr-field__label" for="imp-file">Full backup (.tar.gz)</label>
                <input
                  id="imp-file"
                  class="cr-input"
                  type="file"
                  accept=".gz,.tgz,application/gzip"
                  @change="pickFile"
                />
                <div class="cr-field__help">
                  In cPanel: Files > Backup > Download a Full Account Backup. Up to
                  {{ maxUploadMb }} MB; it is deleted after the import, or after a day.
                </div>
              </div>
              <div>
                <CrButton
                  type="button"
                  variant="primary"
                  :disabled="busy || !backup || !canImportCpanel"
                  @click="upload"
                  >{{ busy ? `Uploading ${progress}%` : 'Upload and read' }}</CrButton
                >
              </div>
            </template>
            <template v-if="form.provider === 'cpanel-url'">
              <div class="cr-field">
                <label class="cr-field__label" for="cp-url">Backup link</label>
                <input
                  id="cp-url"
                  v-model="form.cpUrl"
                  class="cr-input cr-mono"
                  type="url"
                  placeholder="https://…/backup-12.18.2026_10-00-00_user.tar.gz"
                  autocomplete="off"
                  maxlength="4000"
                  required
                />
                <div class="cr-field__help">
                  A direct https link to a cPanel full backup, such as a signed storage link. The
                  server downloads it itself (up to {{ maxUploadMb }} MB), so nothing passes through
                  your computer. Links to private or internal addresses are refused.
                </div>
              </div>
              <div>
                <CrButton type="submit" variant="primary" :disabled="busy || !canFetchUrl">{{
                  busy ? 'Downloading…' : 'Download and read'
                }}</CrButton>
              </div>
              <CrBanner v-if="fetchState" tone="info">{{ fetchState }}</CrBanner>
            </template>
            <template v-if="form.provider === 'cpanel-api'">
              <div class="cr-grid cr-grid--2">
                <div class="cr-field">
                  <label class="cr-field__label" for="cp-host">cPanel host</label>
                  <input
                    id="cp-host"
                    v-model="form.cpHost"
                    class="cr-input cr-mono"
                    placeholder="server1.example.com"
                    maxlength="253"
                    required
                  />
                </div>
                <div class="cr-field">
                  <label class="cr-field__label" for="cp-port">Port</label>
                  <input
                    id="cp-port"
                    v-model="form.cpPort"
                    class="cr-input cr-mono"
                    maxlength="5"
                  />
                </div>
              </div>
              <div class="cr-field">
                <label class="cr-field__label" for="cp-user">cPanel user name</label>
                <input
                  id="cp-user"
                  v-model="form.cpUser"
                  class="cr-input cr-mono"
                  autocomplete="off"
                  maxlength="32"
                  required
                />
              </div>
              <div class="cr-field">
                <label class="cr-field__label" for="cp-token">API token</label>
                <input
                  id="cp-token"
                  v-model="form.cpToken"
                  class="cr-input cr-mono"
                  type="password"
                  autocomplete="off"
                  maxlength="64"
                  required
                />
                <div class="cr-field__help">
                  In cPanel: Security > Manage API Tokens. RootAdmin asks cPanel for a full backup,
                  downloads it over FTPS with a temporary FTP account, then deletes that account and
                  the backup from cPanel. Delete the token afterwards.
                </div>
              </div>
              <div>
                <CrButton type="submit" variant="primary" :disabled="busy || !canFetchCpanel">{{
                  busy ? 'Fetching…' : 'Fetch backup'
                }}</CrButton>
              </div>
              <CrBanner v-if="fetchState" tone="info">{{ fetchState }}</CrBanner>
            </template>
            <div v-if="!isCpanel" class="cr-field">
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
            <div v-if="!isCpanel">
              <CrButton type="submit" variant="primary" :disabled="busy">{{
                busy ? 'Looking…' : 'Find projects'
              }}</CrButton>
            </div>
            <CrBanner v-if="error" tone="critical">{{ error }}</CrBanner>
          </form>
        </CrCard>

        <CrCard
          v-if="isCpanel && uploaded"
          :title="`2. Choose (${uploaded.summary.sites.length} sites, ${uploaded.summary.databases.length} databases)`"
        >
          <div
            v-for="s in uploaded.summary.sites"
            :key="s.docRoot"
            class="cr-card__section cr-stack cr-stack--tight"
          >
            <label class="cr-check">
              <input v-model="picks[s.docRoot].on" type="checkbox" />
              <span class="cr-text-strong">{{ s.domain }}</span>
              <CrBadge v-if="s.wordpress" tone="info">WordPress</CrBadge>
            </label>
            <div class="cr-text-secondary cr-text-sm ra-wrap-line">
              <span class="cr-mono">~/{{ s.docRoot }}</span>
              <template v-if="s.aliases.length"> · {{ s.aliases.join(', ') }}</template>
            </div>
            <div v-if="picks[s.docRoot].on" class="cr-grid cr-grid--2">
              <div class="cr-field">
                <label class="cr-field__label" :for="`n-${s.docRoot}`">Project name</label>
                <input
                  :id="`n-${s.docRoot}`"
                  v-model="picks[s.docRoot].name"
                  class="cr-input"
                  minlength="2"
                  maxlength="80"
                  required
                />
              </div>
              <div class="cr-field">
                <label class="cr-field__label" :for="`d-${s.docRoot}`">Database</label>
                <select
                  :id="`d-${s.docRoot}`"
                  v-model="picks[s.docRoot].database"
                  class="cr-select"
                >
                  <option value="">None</option>
                  <option v-for="d in uploaded.summary.databases" :key="d.dump" :value="d.dump">
                    {{ d.name }} ({{ mb(d.size) }})
                  </option>
                </select>
              </div>
            </div>
          </div>
          <div class="cr-card__section">
            <p class="cr-text-muted cr-text-sm" style="margin: 0">
              Each site runs on PHP 8.4 with Apache, so .htaccess rules keep working. Its files are
              kept in a volume on the server. Email accounts, cron jobs and DNS zones are not
              carried over.
            </p>
          </div>
        </CrCard>

        <CrCard v-if="found && !isCpanel" :title="`2. Choose (${found.length} found)`">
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
          v-if="(isCpanel ? canImportCpanel : canImport) && servers.length"
          class="cr-card__section cr-stack"
          @submit.prevent="isCpanel ? importCpanel() : runImport()"
        >
          <div class="cr-field">
            <label class="cr-field__label" for="imp-server">Server</label>
            <select id="imp-server" v-model="form.serverId" class="cr-select" required>
              <option v-for="s in servers" :key="s.id" :value="s.id">{{ s.name }}</option>
            </select>
          </div>
          <div v-if="!isCpanel" class="cr-field">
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
          <label v-if="!isCpanel" class="cr-check">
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
            <CrButton
              v-if="isCpanel"
              type="submit"
              variant="primary"
              :disabled="!chosenSites.length"
              >Import {{ chosenSites.length || '' }}
              {{ chosenSites.length === 1 ? 'site' : 'sites' }}</CrButton
            >
            <CrButton v-else type="submit" variant="primary" :disabled="!picked.length"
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
