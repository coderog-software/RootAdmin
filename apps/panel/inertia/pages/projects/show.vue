<script setup lang="ts">
import { computed, reactive, ref } from 'vue'
import { Head, router } from '@inertiajs/vue3'
import { Link } from '@adonisjs/inertia/vue'
import { CrBadge, CrButton, CrCard, CrEmptyState } from '@rootadmin/ui'
import AppLayout from '~/layouts/app_layout.vue'
import LogViewer from '~/components/log_viewer.vue'
import VulnCounts from '~/components/vuln_counts.vue'
import { urlFor } from '~/client'
import { type CatalogEntry, when } from '~/operations'
import {
  type BuildView,
  type CronJobView,
  type DeploymentView,
  type ProcessView,
  type ProjectView,
  deployToneOf,
  duration,
  shortSha,
  toneOf,
} from '~/builds'

const props = defineProps<{
  vulnerabilities: {
    buildId: string
    buildNumber: number
    hasInventory: boolean
    scannedAt: string | null
    counts: Record<string, number> | null
  } | null
  project: ProjectView
  builds: BuildView[]
  deployments: DeploymentView[]
  envVars: { environment: string; key: string; secrets: string[] }[]
  processes: ProcessView[]
  cronJobs: CronJobView[]
  addons: { id: string; name: string; kind: string; status: string; variables: string[] }[]
  webhook: { url: string; secret: string | null }
  catalog: CatalogEntry[]
  fleet: {
    ready: boolean
    servers: { id: string; name: string; meshIp: string | null }[]
    hasAddons: boolean
  }
}>()

const can = (name: string) => props.catalog.some((c) => c.name === name)
const showSecret = ref(false)
const removal = reactive({ deleteData: false })
const toDelete = () => document.getElementById('delete')?.scrollIntoView({ behavior: 'smooth' })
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
  healthPath: props.project.healthPath ?? '',
  runtime: props.project.runtime,
  composeFile: props.project.composeFile ?? '',
  composeService: props.project.composeService ?? '',
  memoryMb: props.project.memoryMb ? String(props.project.memoryMb) : '',
  cpus: props.project.cpus ? String(props.project.cpus) : '',
})
function saveSettings() {
  op('project.configure', {
    productionDomain: settings.productionDomain.trim() || null,
    previewDomain: settings.previewDomain.trim() || null,
    containerPort: settings.containerPort ? Number(settings.containerPort) : null,
    autoDeploy: settings.autoDeploy,
    healthPath: settings.healthPath.trim() || null,
    runtime: settings.runtime,
    ...(settings.runtime === 'compose'
      ? {
          composeFile: settings.composeFile.trim() || null,
          composeService: settings.composeService.trim() || null,
        }
      : {}),
    memoryMb: settings.memoryMb ? Number(settings.memoryMb) : null,
    cpus: settings.cpus ? Number(settings.cpus) : null,
  })
}

// Catalogue apps and compose stacks run one copy in production only.
const oneCopy = computed(() => !!props.project.app || props.project.runtime === 'compose')

const scale = ref(String(props.project.replicas))
function applyScale() {
  op('project.scale', { projectId: props.project.id, replicas: Number(scale.value) })
}

// Extra servers production copies also run on, across the mesh (M16).
const nodes = ref<string[]>([...props.project.nodes])
const nodesChanged = computed(
  () => [...nodes.value].sort().join() !== [...props.project.nodes].sort().join()
)
// Scale to zero (M16): minutes without requests before the project sleeps.
const sleepAfter = ref(String(props.project.sleepAfterMinutes ?? 0))
function applySleep() {
  op('project.sleep.set', { minutes: Number(sleepAfter.value) })
}

function applyNodes() {
  op('project.servers.set', { serverIds: nodes.value })
}

const newProc = reactive({ name: '', command: '' })
const newCron = reactive({ name: '', schedule: '', command: '' })
const cronTone = { succeeded: 'success', failed: 'critical', running: 'attention' } as const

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
          <template v-if="project.app">App: {{ project.app }}</template>
          <template v-else
            >{{ project.repoUrl }} <span class="cr-mono">@{{ project.branch }}</span></template
          >
          · on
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
        <Link route="projects.traffic" :params="{ id: project.id }" class="cr-btn cr-btn--plain"
          >Traffic</Link
        >
        <CrButton
          v-if="project.app && builds[0] && can('project.deploy')"
          variant="primary"
          @click="op('project.deploy', { buildId: builds[0].id, environment: 'production' })"
          >Redeploy</CrButton
        >
        <CrButton
          v-else-if="!project.app && can('project.build')"
          variant="primary"
          @click="op('project.build')"
          >Build and deploy</CrButton
        >
        <CrButton v-if="can('project.delete')" variant="plain" @click="toDelete">Delete</CrButton>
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
                    <CrBadge v-if="d.replicas > 1" tone="info" style="margin-left: 6px"
                      >{{ d.replicas }} copies</CrBadge
                    >
                    <CrBadge v-if="d.sleeping" tone="magic" style="margin-left: 6px"
                      >Sleeping</CrBadge
                    >
                  </td>
                  <td class="is-num">
                    <CrButton
                      v-if="can('project.wake') && d.sleeping"
                      size="sm"
                      @click="op('project.wake', { deploymentId: d.id })"
                      >Wake now</CrButton
                    >
                    <CrButton
                      v-if="
                        can('project.sleep') &&
                        d.status === 'active' &&
                        !d.sleeping &&
                        d.hostname &&
                        project.sleepAfterMinutes
                      "
                      size="sm"
                      variant="plain"
                      @click="op('project.sleep', { deploymentId: d.id })"
                      >Sleep now</CrButton
                    >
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
            <div v-if="!oneCopy && settings.runtime !== 'compose'" class="cr-field">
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
            <div v-if="!project.app" class="cr-field">
              <label class="cr-field__label" for="set-runtime">Runtime</label>
              <select
                id="set-runtime"
                v-model="settings.runtime"
                class="cr-select"
                :disabled="!can('project.configure')"
              >
                <option value="auto">Automatic: native when the server can</option>
                <option value="native">Native (no Docker)</option>
                <option value="docker">Docker container</option>
                <option value="compose">Docker Compose file from the repository</option>
              </select>
              <div class="cr-field__help">
                Native: static sites are served by Caddy and Node apps run as their own system user.
                Compose: the repository's own compose file runs as one stack, one copy, production
                only. Takes effect on the next build.
              </div>
            </div>
            <template v-if="!project.app && settings.runtime === 'compose'">
              <div class="cr-grid cr-grid--2">
                <div class="cr-field">
                  <label class="cr-field__label" for="set-compose-file">Compose file</label>
                  <input
                    id="set-compose-file"
                    v-model="settings.composeFile"
                    class="cr-input cr-mono"
                    placeholder="compose.yaml"
                    :disabled="!can('project.configure')"
                  />
                </div>
                <div class="cr-field">
                  <label class="cr-field__label" for="set-compose-web">Web service</label>
                  <input
                    id="set-compose-web"
                    v-model="settings.composeService"
                    class="cr-input cr-mono"
                    placeholder="The only one, or web"
                    :disabled="!can('project.configure')"
                  />
                </div>
              </div>
              <div class="cr-field__help">
                Not allowed: privileged services, host folders, host networking, devices, extra
                capabilities and env_file. Named volumes keep their data between deploys.
              </div>
            </template>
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
            <div class="cr-field">
              <label class="cr-field__label" for="set-health">Health check path</label>
              <input
                id="set-health"
                v-model="settings.healthPath"
                class="cr-input cr-mono"
                placeholder="/health (empty: port check)"
                :disabled="!can('project.configure')"
              />
              <div class="cr-field__help">
                Must answer 2xx or 3xx before a deploy takes traffic.
              </div>
            </div>
            <div class="cr-grid cr-grid--2">
              <div class="cr-field">
                <label class="cr-field__label" for="set-mem">Memory (MB)</label>
                <input
                  id="set-mem"
                  v-model="settings.memoryMb"
                  class="cr-input"
                  inputmode="numeric"
                  placeholder="No limit"
                  :disabled="!can('project.configure')"
                />
              </div>
              <div class="cr-field">
                <label class="cr-field__label" for="set-cpus">CPU cores</label>
                <input
                  id="set-cpus"
                  v-model="settings.cpus"
                  class="cr-input"
                  inputmode="decimal"
                  placeholder="No limit"
                  :disabled="!can('project.configure')"
                />
              </div>
            </div>
            <label v-if="!project.app" class="cr-check">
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

        <CrCard v-if="!oneCopy" title="Scaling">
          <form class="cr-card__section cr-stack" @submit.prevent="applyScale">
            <p class="cr-text-secondary cr-text-sm" style="margin: 0">
              Production runs this many copies of the web container, on the project's server and any
              servers ticked below. The edge spreads requests over them and skips a copy that fails
              its health check. Changing it applies to the live deployment right away. Previews run
              one copy.
            </p>
            <div class="cr-field">
              <label class="cr-field__label" for="set-replicas">Copies</label>
              <input
                id="set-replicas"
                v-model="scale"
                class="cr-input"
                type="number"
                min="1"
                max="10"
                style="max-width: 120px"
                :disabled="!can('project.scale')"
              />
              <div class="cr-field__help">
                Live now: {{ production ? production.replicas : 0 }}. Each copy gets the memory and
                CPU limits above.
              </div>
            </div>
            <div v-if="can('project.scale')">
              <CrButton type="submit" :disabled="Number(scale) === project.replicas && !!production"
                >Scale</CrButton
              >
            </div>
          </form>
          <form class="cr-card__section cr-stack" @submit.prevent="applySleep">
            <div class="cr-field">
              <label class="cr-field__label" for="set-sleep">Sleep when idle</label>
              <select
                id="set-sleep"
                v-model="sleepAfter"
                class="cr-select"
                style="max-width: 240px"
                :disabled="!can('project.sleep.set')"
              >
                <option value="0">Never</option>
                <option value="15">After 15 minutes without requests</option>
                <option value="60">After 1 hour</option>
                <option value="360">After 6 hours</option>
                <option value="1440">After 1 day</option>
                <option
                  v-if="![0, 15, 60, 360, 1440].includes(project.sleepAfterMinutes ?? 0)"
                  :value="String(project.sleepAfterMinutes)"
                >
                  After {{ project.sleepAfterMinutes }} minutes
                </option>
              </select>
              <div class="cr-field__help">
                Stops every copy when nobody visits, so it uses no memory or CPU. The next visitor
                sees a short "Starting…" page while it starts again, usually a few seconds. Projects
                with workers cannot sleep.
              </div>
            </div>
            <div v-if="can('project.sleep.set')">
              <CrButton
                type="submit"
                :disabled="Number(sleepAfter) === (project.sleepAfterMinutes ?? 0)"
                >Save</CrButton
              >
            </div>
          </form>
          <form
            v-if="fleet.servers.length || project.nodes.length"
            class="cr-card__section cr-stack"
            @submit.prevent="applyNodes"
          >
            <div class="cr-field">
              <span class="cr-field__label">Also run on</span>
              <label v-for="s in fleet.servers" :key="s.id" class="cr-check">
                <input
                  v-model="nodes"
                  type="checkbox"
                  :value="s.id"
                  :disabled="!can('project.servers.set') || !fleet.ready || fleet.hasAddons"
                />
                <span
                  >{{ s.name }} <span class="cr-mono cr-text-secondary">{{ s.meshIp }}</span></span
                >
              </label>
              <div class="cr-field__help">
                <template v-if="fleet.hasAddons"
                  >This project uses add-ons, which only its own server reaches, so it stays on one
                  server.</template
                >
                <template v-else-if="!fleet.ready"
                  >Join this project's server to the mesh and set up the registry on the Servers
                  page first.</template
                >
                <template v-else
                  >Copies are spread over {{ project.serverName }} and the servers ticked here. They
                  pull the image from the private registry and the edge reaches them over the mesh.
                  Applies on the next deploy or scale.</template
                >
              </div>
            </div>
            <div v-if="can('project.servers.set')">
              <CrButton type="submit" :disabled="!nodesChanged">Save servers</CrButton>
            </div>
          </form>
        </CrCard>

        <CrCard v-if="!oneCopy" title="Workers">
          <div class="cr-card__section cr-stack">
            <p v-if="!processes.length" class="cr-text-secondary" style="margin: 0">
              Long-running processes from the same image, such as a queue worker. They deploy and
              roll back with production.
            </p>
            <div v-for="p in processes" :key="p.id" class="cr-kv">
              <span class="cr-kv__key"
                ><span class="cr-text-strong">{{ p.name }}</span>
                <span class="cr-mono"> {{ p.command }}</span></span
              >
              <CrButton
                v-if="can('project.process.remove')"
                size="sm"
                variant="plain"
                @click="op('project.process.remove', { name: p.name })"
                >Remove</CrButton
              >
            </div>
            <form
              v-if="can('project.process.set')"
              class="cr-stack"
              @submit.prevent="op('project.process.set', { ...newProc })"
            >
              <input
                v-model="newProc.name"
                class="cr-input"
                placeholder="queue"
                aria-label="Worker name"
              />
              <input
                v-model="newProc.command"
                class="cr-input cr-mono"
                placeholder="php artisan queue:work"
                aria-label="Worker command"
              />
              <div><CrButton type="submit">Add worker</CrButton></div>
            </form>
          </div>
        </CrCard>

        <CrCard v-if="!oneCopy" title="Cron jobs">
          <div class="cr-card__section cr-stack">
            <p v-if="!cronJobs.length" class="cr-text-secondary" style="margin: 0">
              Commands on a schedule (UTC), each run fresh from the live production build.
            </p>
            <div v-for="c in cronJobs" :key="c.id" class="cr-stack cr-stack--tight">
              <div class="cr-inline cr-inline--between">
                <span>
                  <span class="cr-text-strong">{{ c.name }}</span>
                  <span class="cr-mono cr-text-muted"> {{ c.schedule }}</span>
                </span>
                <CrBadge
                  v-if="c.lastStatus"
                  :tone="cronTone[c.lastStatus as keyof typeof cronTone]"
                  dot
                  >{{ c.lastStatus }}</CrBadge
                >
              </div>
              <div class="cr-mono cr-text-muted ra-wrap-line">{{ c.command }}</div>
              <div class="cr-text-muted">
                <template v-if="c.lastRunAt">Last {{ when(c.lastRunAt) }}. </template>
                <template v-if="c.nextRunAt">Next {{ when(c.nextRunAt) }}.</template>
                <template v-if="!c.enabled">Paused.</template>
              </div>
              <span class="cr-inline">
                <CrButton
                  v-if="can('project.cron.run')"
                  size="sm"
                  @click="
                    router.post(urlFor('operations.store'), {
                      name: 'project.cron.run',
                      input: { cronJobId: c.id },
                    })
                  "
                  >Run now</CrButton
                >
                <Link
                  v-if="c.lastOperationId"
                  route="operations.show"
                  :params="{ id: c.lastOperationId }"
                  class="cr-link"
                  >Last output</Link
                >
                <CrButton
                  v-if="can('project.cron.remove')"
                  size="sm"
                  variant="plain"
                  @click="op('project.cron.remove', { name: c.name })"
                  >Remove</CrButton
                >
              </span>
            </div>
            <form
              v-if="can('project.cron.set')"
              class="cr-stack"
              @submit.prevent="op('project.cron.set', { ...newCron })"
            >
              <input
                v-model="newCron.name"
                class="cr-input"
                placeholder="nightly-report"
                aria-label="Cron name"
              />
              <input
                v-model="newCron.schedule"
                class="cr-input cr-mono"
                placeholder="*/5 * * * *  or  @daily"
                aria-label="Cron schedule"
              />
              <input
                v-model="newCron.command"
                class="cr-input cr-mono"
                placeholder="php artisan schedule:run"
                aria-label="Cron command"
              />
              <div><CrButton type="submit">Add cron job</CrButton></div>
            </form>
          </div>
        </CrCard>

        <CrCard title="Databases">
          <div class="cr-card__section cr-stack">
            <p v-if="!addons.length" class="cr-text-secondary" style="margin: 0">
              None connected.
              <Link route="databases.index" class="cr-link">Add a database or storage</Link> on this
              server, then connect it here from its page.
            </p>
            <div v-for="a in addons" :key="a.id" class="cr-kv">
              <span class="cr-kv__key">
                <Link route="databases.show" :params="{ id: a.id }" class="cr-link">{{
                  a.name
                }}</Link>
                <span class="cr-text-muted"> · {{ a.kind }}</span>
              </span>
              <span class="cr-mono ra-wrap-line">{{ a.variables.join(', ') }}</span>
            </div>
          </div>
        </CrCard>

        <CrCard title="Environment variables">
          <div class="cr-card__section cr-stack">
            <p v-if="!envVars.length" class="cr-text-secondary" style="margin: 0">
              None yet. <span class="cr-mono">PORT</span> is always set to the container port.
            </p>
            <div v-for="v in envVars" :key="v.environment + v.key" class="cr-kv">
              <span class="cr-kv__key"
                ><span class="cr-mono">{{ v.key }}</span> · {{ v.environment }}
                <template v-if="v.secrets.length">
                  · from
                  <Link route="secrets.index" class="cr-mono">{{ v.secrets.join(', ') }}</Link>
                </template></span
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
                placeholder="Value, or ${secret:NAME} from the vault"
                aria-label="Value"
                autocomplete="off"
              />
              <div><CrButton type="submit">Add variable</CrButton></div>
            </form>
          </div>
        </CrCard>

        <CrCard v-if="vulnerabilities" title="Known vulnerabilities">
          <div class="cr-card__section cr-stack">
            <VulnCounts v-if="vulnerabilities.counts" :counts="vulnerabilities.counts" />
            <p class="cr-text-secondary cr-text-sm" style="margin: 0">
              Build #{{ vulnerabilities.buildNumber }}:
              {{
                vulnerabilities.scannedAt
                  ? `checked ${when(vulnerabilities.scannedAt)}`
                  : vulnerabilities.hasInventory
                    ? 'not checked yet'
                    : 'no package list (build again to list its packages)'
              }}
            </p>
            <div class="cr-inline">
              <Link
                v-if="vulnerabilities.counts"
                route="security.build"
                :params="{ id: vulnerabilities.buildId }"
                class="cr-btn cr-btn--sm"
                >Details</Link
              >
              <CrButton
                v-if="vulnerabilities.hasInventory && can('project.scan')"
                size="sm"
                @click="op('project.scan', { buildId: vulnerabilities.buildId })"
                >Check now</CrButton
              >
            </div>
          </div>
        </CrCard>

        <CrCard v-if="!project.app" title="Push to deploy">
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

        <CrCard v-if="production && can('project.deploy')" title="Production logs">
          <div class="cr-card__section">
            <LogViewer :id="production.id" kind="deployment" />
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

        <CrCard v-if="can('project.delete')" id="delete" title="Delete">
          <form
            class="cr-card__section cr-stack"
            @submit.prevent="op('project.delete', { deleteData: removal.deleteData })"
          >
            <p class="cr-text-secondary" style="margin: 0">
              Stops every copy and worker, removes its domains and deletes the project with its
              builds.
            </p>
            <label class="cr-check">
              <input v-model="removal.deleteData" type="checkbox" />
              <span>Also delete its data volumes (cannot be undone)</span>
            </label>
            <div><CrButton type="submit" variant="critical">Delete project</CrButton></div>
          </form>
        </CrCard>
      </div>
    </div>
  </AppLayout>
</template>
