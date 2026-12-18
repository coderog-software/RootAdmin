<script setup lang="ts">
import { computed, reactive, ref } from 'vue'
import { Head, router } from '@inertiajs/vue3'
import { Link } from '@adonisjs/inertia/vue'
import { CrBadge, CrBanner, CrButton, CrCard, CrEmptyState } from '@rootadmin/ui'
import AppLayout from '~/layouts/app_layout.vue'
import { urlFor } from '~/client'
import { type Json, when } from '~/operations'

type DeploymentView = {
  id: string
  number: number
  environment: string
  branch: string
  hostname: string | null
  status: string
  sleeping: boolean
  error: string | null
  copies: number
  createdAt: string | null
}
type BuildView = {
  id: string
  number: number
  status: string
  branch: string
  commit: string | null
  message: string | null
  createdAt: string | null
}

const props = defineProps<{
  /** A customer's own person, or a reseller's person looking at a customer's project (M17). */
  area: 'customer' | 'reseller'
  customer: { id: string; name: string }
  /** The reseller's verified domains: projects may use them and names under them. */
  domains: string[]
  suspended: boolean
  project: {
    id: string
    name: string
    branch: string
    productionDomain: string | null
    previewDomain: string | null
    replicas: number
    memoryMb: number | null
    cpus: number | null
    autoDeploy: boolean
    healthPath: string | null
    containerPort: number | null
    sleepAfterMinutes: number | null
  }
  deployments: DeploymentView[]
  builds: BuildView[]
  env: { key: string; environment: string }[]
  processes: { name: string; command: string }[]
  crons: {
    id: number
    name: string
    schedule: string
    command: string
    enabled: boolean
    lastStatus: string | null
  }[]
  links: { addonId: string; name: string; prefix: string }[]
  addons: { id: string; name: string; kind: string }[]
  secrets: string[]
}>()

const op = (name: string, input: Record<string, Json> = {}) =>
  router.post(urlFor('operations.store'), {
    name,
    input: { projectId: props.project.id, ...input },
  })

const live = computed(() =>
  props.deployments.find((d) => d.environment === 'production' && d.status === 'active')
)
const previews = computed(() =>
  props.deployments.filter((d) => d.environment === 'preview' && d.status === 'active')
)
const tone = (s: string) =>
  s === 'succeeded' || s === 'active'
    ? 'success'
    : s === 'failed'
      ? 'critical'
      : s === 'running' || s === 'building'
        ? 'info'
        : undefined

const scale = ref(String(props.project.replicas))
const envDraft = reactive({ key: '', value: '', environment: 'production' })
function setEnv() {
  op('project.env.set', {
    key: envDraft.key.trim(),
    value: envDraft.value,
    environment: envDraft.environment,
  })
  envDraft.value = ''
}
const linkDraft = ref('')
const unlinked = computed(() =>
  props.addons.filter((a) => !props.links.some((l) => l.addonId === a.id))
)

const log = reactive({ title: '', text: '', loading: false })
async function show(url: string, title: string) {
  Object.assign(log, { title, text: '', loading: true })
  try {
    const res = await fetch(url, { headers: { Accept: 'application/json' } })
    const body = (await res.json()) as { text?: string; error?: string }
    log.text = body.text ?? body.error ?? 'No output'
  } catch {
    log.text = 'Could not load the log'
  }
  log.loading = false
}
const reseller = computed(() => props.area === 'reseller')
const buildLogUrl = (id: string) =>
  reseller.value ? urlFor('reseller.builds.log', { id }) : urlFor('portal.builds.log', { id })
const runtimeLogUrl = (id: string) =>
  reseller.value ? urlFor('reseller.logs', { id }) : urlFor('portal.logs', { id })

const domainDraft = reactive({
  productionDomain: props.project.productionDomain ?? '',
  previewDomain: props.project.previewDomain ?? '',
})
const saveDomains = () =>
  op('project.configure', {
    productionDomain: domainDraft.productionDomain.trim() || null,
    previewDomain: domainDraft.previewDomain.trim() || null,
  })
const deleting = ref(false)
</script>

<template>
  <Head :title="project.name" />
  <AppLayout :title="project.name">
    <div class="cr-page-header">
      <div>
        <Link
          v-if="reseller"
          route="reseller.customers.show"
          :params="{ id: customer.id }"
          class="cr-text-muted cr-text-sm"
          >← {{ customer.name }}</Link
        >
        <Link v-else route="portal.index" class="cr-text-muted cr-text-sm">← Your projects</Link>
        <h1 class="cr-h1">{{ project.name }}</h1>
        <div class="cr-page-header__meta">
          Branch <code class="cr-mono">{{ project.branch }}</code>
          <template v-if="project.productionDomain">
            · <span class="cr-mono">{{ project.productionDomain }}</span></template
          >
        </div>
      </div>
      <div v-if="!suspended" class="cr-page-header__actions">
        <CrButton @click="op('project.build')">Build now</CrButton>
      </div>
    </div>

    <CrBanner v-if="suspended" tone="critical" class="ra-gap">
      {{ reseller ? 'This customer is' : 'Your account is' }} suspended, so this project is offline
      and changes are paused.
    </CrBanner>

    <div class="ra-ops-grid">
      <div class="cr-stack cr-stack--loose">
        <CrCard title="Production">
          <div class="cr-card__section cr-stack">
            <div v-if="!live" class="cr-text-secondary">Not deployed yet.</div>
            <template v-else>
              <div class="cr-inline">
                <CrBadge :tone="live.sleeping ? 'info' : 'success'">{{
                  live.sleeping ? 'Asleep' : 'Live'
                }}</CrBadge>
                <span>Deployment #{{ live.number }} · {{ live.copies }} copies</span>
                <span class="cr-text-muted">{{ when(live.createdAt) }}</span>
              </div>
              <div class="cr-inline">
                <CrButton
                  size="sm"
                  variant="plain"
                  @click="show(runtimeLogUrl(live.id), `Deployment #${live.number} logs`)"
                  >Show logs</CrButton
                >
                <CrButton
                  v-if="live.sleeping && !suspended"
                  size="sm"
                  variant="plain"
                  @click="op('project.wake')"
                  >Wake now</CrButton
                >
              </div>
            </template>
            <form
              v-if="!suspended"
              class="cr-inline"
              @submit.prevent="op('project.scale', { replicas: Number(scale) })"
            >
              <label class="cr-field__label" for="portal-scale">Copies</label>
              <input
                id="portal-scale"
                v-model="scale"
                class="cr-input ra-narrow"
                inputmode="numeric"
              />
              <CrButton type="submit" size="sm">Scale</CrButton>
            </form>
            <div class="cr-text-sm cr-text-muted">
              Each copy: {{ project.memoryMb ?? '—' }} MB, {{ project.cpus ?? '—' }} CPU.
            </div>
          </div>
        </CrCard>

        <CrCard title="Builds">
          <div v-if="!builds.length" class="cr-card__section">
            <CrEmptyState title="No builds yet" icon="rocket" center
              >Push to {{ project.branch }} or press Build now.</CrEmptyState
            >
          </div>
          <div v-else class="cr-table-wrap">
            <table class="cr-table">
              <tbody>
                <tr v-for="b in builds" :key="b.id">
                  <td>
                    #{{ b.number }}
                    <CrBadge :tone="tone(b.status)">{{ b.status }}</CrBadge>
                    <div class="cr-text-sm cr-text-muted">
                      {{ b.branch
                      }}<template v-if="b.commit">
                        · <code class="cr-mono">{{ b.commit }}</code></template
                      >
                      · {{ when(b.createdAt) }}
                    </div>
                  </td>
                  <td>
                    <div class="cr-inline">
                      <CrButton
                        size="sm"
                        variant="plain"
                        @click="show(buildLogUrl(b.id), `Build #${b.number} log`)"
                        >Log</CrButton
                      >
                      <CrButton
                        v-if="b.status === 'succeeded' && !suspended"
                        size="sm"
                        variant="plain"
                        @click="op('project.deploy', { buildId: b.id, environment: 'production' })"
                        >Deploy to production</CrButton
                      >
                    </div>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </CrCard>

        <CrCard v-if="log.title" :title="log.title">
          <div class="cr-card__section">
            <pre class="ra-log">{{ log.loading ? 'Loading…' : log.text }}</pre>
          </div>
        </CrCard>

        <CrCard v-if="previews.length" title="Previews">
          <div class="cr-card__section cr-stack">
            <div v-for="d in previews" :key="d.id" class="cr-inline ra-spread">
              <span
                ><code class="cr-mono">{{ d.branch }}</code> ·
                {{ d.hostname ?? 'no hostname' }}</span
              >
              <CrButton
                v-if="!suspended"
                size="sm"
                variant="plain"
                @click="op('project.undeploy', { environment: 'preview', branch: d.branch })"
                >Stop</CrButton
              >
            </div>
          </div>
        </CrCard>
      </div>

      <div class="cr-stack cr-stack--loose">
        <CrCard title="Environment variables">
          <div class="cr-card__section cr-stack">
            <div v-if="!env.length" class="cr-text-secondary">None yet.</div>
            <div v-for="v in env" :key="v.environment + v.key" class="cr-inline ra-spread">
              <span
                ><code class="cr-mono">{{ v.key }}</code>
                <span class="cr-text-muted">· {{ v.environment }}</span></span
              >
              <CrButton
                v-if="!suspended"
                size="sm"
                variant="plain"
                @click="op('project.env.unset', { key: v.key, environment: v.environment })"
                >Remove</CrButton
              >
            </div>
            <form v-if="!suspended" class="cr-stack" @submit.prevent="setEnv">
              <input
                v-model="envDraft.key"
                class="cr-input cr-mono"
                placeholder="NAME"
                aria-label="Name"
                required
              />
              <input
                v-model="envDraft.value"
                type="password"
                class="cr-input"
                placeholder="Value"
                aria-label="Value"
                autocomplete="new-password"
                required
              />
              <select v-model="envDraft.environment" class="cr-select" aria-label="Environment">
                <option value="production">Production</option>
                <option value="preview">Previews</option>
              </select>
              <div><CrButton type="submit" size="sm">Save variable</CrButton></div>
              <div class="cr-text-sm cr-text-muted">
                Values are write-only. Applied at the next deploy.
                <template v-if="secrets.length">
                  Secrets your provider stored for this project:
                  <code v-for="s in secrets" :key="s" class="cr-mono"
                    >${secret:{{ s }}}
                  </code></template
                >
              </div>
            </form>
          </div>
        </CrCard>

        <CrCard title="Databases and storage">
          <div class="cr-card__section cr-stack">
            <div v-if="!links.length" class="cr-text-secondary">None linked.</div>
            <div v-for="l in links" :key="l.addonId" class="cr-inline ra-spread">
              <span
                >{{ l.name
                }}<span v-if="l.prefix" class="cr-text-muted"> · {{ l.prefix }}_</span></span
              >
              <CrButton
                v-if="!suspended"
                size="sm"
                variant="plain"
                @click="op('addon.unlink', { addonId: l.addonId })"
                >Unlink</CrButton
              >
            </div>
            <form
              v-if="unlinked.length && !suspended"
              class="cr-inline"
              @submit.prevent="op('addon.link', { addonId: linkDraft })"
            >
              <select v-model="linkDraft" class="cr-select" aria-label="Add-on to link">
                <option value="" disabled>Link an add-on…</option>
                <option v-for="a in unlinked" :key="a.id" :value="a.id">
                  {{ a.name }} ({{ a.kind }})
                </option>
              </select>
              <CrButton type="submit" size="sm" :disabled="!linkDraft">Link</CrButton>
            </form>
          </div>
        </CrCard>

        <CrCard v-if="processes.length || crons.length" title="Workers and cron jobs">
          <div class="cr-card__section cr-stack">
            <div v-for="p in processes" :key="p.name">
              <span class="cr-text-strong">{{ p.name }}</span>
              <div class="cr-text-sm cr-mono cr-text-muted">{{ p.command }}</div>
            </div>
            <div v-for="c in crons" :key="c.id" class="cr-inline ra-spread">
              <span>
                <span class="cr-text-strong">{{ c.name }}</span>
                <span class="cr-text-muted">
                  · <code class="cr-mono">{{ c.schedule }}</code></span
                >
              </span>
              <CrButton
                v-if="!suspended"
                size="sm"
                variant="plain"
                @click="
                  router.post(urlFor('operations.store'), {
                    name: 'project.cron.run',
                    input: { cronJobId: c.id },
                  })
                "
                >Run now</CrButton
              >
            </div>
          </div>
        </CrCard>

        <template v-if="reseller">
          <CrCard title="Domains">
            <form class="cr-card__section cr-stack" @submit.prevent="saveDomains">
              <p class="cr-text-sm cr-text-secondary">
                <template v-if="domains.length">
                  Use your verified domains or names under them:
                  <code v-for="d in domains" :key="d" class="cr-mono"> {{ d }}</code>. Point the
                  name's DNS at the server first.
                </template>
                <template v-else>
                  Verify a domain under Team and brand first. Then you can use it, and names under
                  it, here.
                </template>
              </p>
              <div class="cr-field">
                <label class="cr-field__label" for="domain-production">Production domain</label>
                <input
                  id="domain-production"
                  v-model="domainDraft.productionDomain"
                  class="cr-input cr-mono"
                  maxlength="253"
                  placeholder="www.example.com"
                />
              </div>
              <div class="cr-field">
                <label class="cr-field__label" for="domain-preview">Preview domain</label>
                <input
                  id="domain-preview"
                  v-model="domainDraft.previewDomain"
                  class="cr-input cr-mono"
                  maxlength="253"
                  placeholder="preview.example.com"
                />
                <div class="cr-field__help">
                  Each branch gets its own name under it, e.g. feature-x.preview.example.com.
                </div>
              </div>
              <div>
                <CrButton type="submit" :disabled="suspended">Save domains</CrButton>
              </div>
            </form>
          </CrCard>

          <CrCard title="Delete project">
            <div class="cr-card__section cr-stack">
              <p class="cr-text-sm cr-text-secondary">
                Deletes the project and its build history. Undeploy it first so nothing keeps
                running.
              </p>
              <div class="cr-inline">
                <CrButton v-if="!deleting" variant="critical" @click="deleting = true"
                  >Delete project</CrButton
                >
                <template v-else>
                  <CrButton variant="critical" @click="op('project.delete')"
                    >Delete {{ project.name }}</CrButton
                  >
                  <CrButton variant="plain" @click="deleting = false">Cancel</CrButton>
                </template>
              </div>
            </div>
          </CrCard>
        </template>
      </div>
    </div>
  </AppLayout>
</template>
