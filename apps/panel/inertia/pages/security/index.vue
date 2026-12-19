<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { Head, router } from '@inertiajs/vue3'
import { Link } from '@adonisjs/inertia/vue'
import { CrBadge, CrBanner, CrButton, CrCard, CrEmptyState } from '@rootadmin/ui'
import AppLayout from '~/layouts/app_layout.vue'
import VulnCounts from '~/components/vuln_counts.vue'
import { type Json, when } from '~/operations'
import { urlFor } from '~/client'

type Severity = 'critical' | 'warning' | 'info'
type Finding = { id: string; severity: Severity; title: string; detail: string; fix: string }
type Protection = {
  allowIps: string[]
  denyIps: string[]
  blockPaths: string[]
  maxBodyMb: number
  securityHeaders: boolean
  rateLimit: number
  banMinutes: number
}
type DomainView = { hostname: string; status: string; active: boolean; protection: Protection }
type Rule = { port: number; proto: 'tcp' | 'udp'; from: string; action: 'allow' | 'deny' }
type Report = {
  ssh: { error?: string; ports: number[]; settings: Record<string, string> }
  logins: {
    error?: string
    failed: number
    invalidUsers: number
    accepted: { time: string; user: string; from: string; method: string }[]
    topFailing: { ip: string; count: number }[]
  }
  updates: {
    error?: string
    pending: number
    security: number
    securityPackages: string[]
    rebootRequired: boolean
  }
  firewall: {
    error?: string
    available: boolean
    active: boolean
    defaultIncoming: string
    rules: string[]
  }
}

const props = defineProps<{
  servers: {
    id: string
    name: string
    status: string
    score: number | null
    scannedAt: string | null
    critical: number
    warnings: number
  }[]
  selected: {
    id: string
    name: string
    score: number | null
    scannedAt: string | null
    findings: Finding[]
    report: Json
    rules: Rule[]
    firewallAppliedAt: string | null
    domains: DomainView[]
  } | null
  commonProbes: string[]
  scanBuilds: boolean
  agentMtls: {
    url: string | null
    pin: string | null
    required: boolean
    servers: { id: string; name: string; status: string; mtls: boolean; expiresAt: string | null }[]
  }
  projects: {
    id: string
    name: string
    build: { id: string; number: number; hasInventory: boolean } | null
    scannedAt: string | null
    packages: number | null
    counts: Record<string, number> | null
  }[]
}>()

const mtlsCount = computed(() => props.agentMtls.servers.filter((s) => s.mtls).length)
const report = computed(() => props.selected?.report as unknown as Report | null)
const op = (name: string, input: Record<string, Json>) =>
  router.post(urlFor('operations.store'), { name, input })

const rules = ref<Rule[]>([])
watch(
  () => props.selected?.rules,
  (r) => (rules.value = (r ?? []).map((x) => ({ ...x }))),
  { immediate: true }
)
const addRule = (r: Partial<Rule> = {}) =>
  rules.value.push({ port: 443, proto: 'tcp', from: 'any', action: 'allow', ...r })
function addWeb() {
  for (const port of [80, 443]) {
    if (!rules.value.some((r) => r.port === port && r.action === 'allow' && r.from === 'any')) {
      addRule({ port })
    }
  }
}
const block = (ip: string) =>
  addRule({ port: report.value?.ssh.ports[0] ?? 22, from: ip, action: 'deny' })
const apply = () =>
  op('server.firewall.set', {
    serverId: props.selected!.id,
    rules: rules.value.map((r) => ({ ...r, port: Number(r.port) })),
  })

const editing = ref<string | null>(null)
const pform = ref({
  allowIps: '',
  denyIps: '',
  blockPaths: '',
  maxBodyMb: 0,
  securityHeaders: false,
  rateLimit: 0,
  banMinutes: 10,
})
const lines = (s: string) =>
  s
    .split(/[\s,]+/)
    .map((x) => x.trim())
    .filter(Boolean)
function editDomain(d: DomainView) {
  editing.value = d.hostname
  pform.value = {
    allowIps: d.protection.allowIps.join('\n'),
    denyIps: d.protection.denyIps.join('\n'),
    blockPaths: d.protection.blockPaths.join('\n'),
    maxBodyMb: d.protection.maxBodyMb,
    securityHeaders: d.protection.securityHeaders,
    rateLimit: d.protection.rateLimit,
    banMinutes: d.protection.banMinutes,
  }
}
function addProbes() {
  pform.value.blockPaths = [
    ...new Set([...lines(pform.value.blockPaths), ...props.commonProbes]),
  ].join('\n')
}
const saveProtection = () =>
  op('domain.protect.set', {
    hostname: editing.value!,
    allowIps: lines(pform.value.allowIps),
    denyIps: lines(pform.value.denyIps),
    blockPaths: lines(pform.value.blockPaths),
    maxBodyMb: Number(pform.value.maxBodyMb) || 0,
    securityHeaders: pform.value.securityHeaders,
    rateLimit: Number(pform.value.rateLimit) || 0,
    banMinutes: Number(pform.value.banMinutes) || 10,
  })
function summary(p: Protection) {
  const parts: string[] = []
  if (p.allowIps.length) parts.push(`only ${p.allowIps.length} allowed`)
  if (p.denyIps.length) parts.push(`${p.denyIps.length} denied`)
  if (p.blockPaths.length) parts.push(`${p.blockPaths.length} paths blocked`)
  if (p.maxBodyMb) parts.push(`bodies up to ${p.maxBodyMb} MB`)
  if (p.securityHeaders) parts.push('security headers')
  if (p.rateLimit) parts.push(`${p.rateLimit} requests a minute, then ${p.banMinutes} min block`)
  return parts.join(' · ')
}

const tone = { critical: 'critical', warning: 'attention', info: 'info' } as const
const scoreTone = (s: number | null) =>
  s === null ? undefined : s >= 90 ? 'success' : s >= 60 ? 'attention' : 'critical'
const sshLabels: Record<string, string> = {
  permitrootlogin: 'Root login',
  passwordauthentication: 'Password logins',
  kbdinteractiveauthentication: 'Keyboard-interactive logins',
  pubkeyauthentication: 'Key logins',
  permitemptypasswords: 'Empty passwords',
  maxauthtries: 'Tries per connection',
  x11forwarding: 'X11 forwarding',
}
</script>

<template>
  <Head title="Security" />
  <AppLayout title="Security">
    <div class="cr-page-header">
      <div>
        <h1 class="cr-h1">Security</h1>
        <div class="cr-page-header__meta ra-wrap-line">
          What to fix on each server: SSH settings and logins, waiting security updates and the
          firewall. Scans only read; firewall changes need an admin, and SSH always stays open.
        </div>
      </div>
    </div>

    <CrCard v-if="!selected">
      <div class="cr-card__section">
        <CrEmptyState title="No servers yet" icon="lock" center
          >Add a server first, then scan it here.</CrEmptyState
        >
      </div>
    </CrCard>

    <div v-else class="ra-ops-grid">
      <div class="cr-stack cr-stack--loose">
        <CrCard :title="`${selected.name}: what to fix`">
          <template #actions>
            <CrBadge v-if="selected.score !== null" :tone="scoreTone(selected.score)"
              >Score {{ selected.score }}</CrBadge
            >
          </template>
          <div class="cr-card__section cr-stack">
            <div class="cr-inline">
              <CrButton
                variant="primary"
                size="sm"
                @click="op('server.security.scan', { serverId: selected.id })"
                >Scan now</CrButton
              >
              <span class="cr-text-secondary cr-text-sm">{{
                selected.scannedAt ? `Last scan ${when(selected.scannedAt)}` : 'Not scanned yet'
              }}</span>
            </div>
            <CrBanner v-if="selected.scannedAt && !selected.findings.length" tone="success"
              >Nothing to fix. Well done.</CrBanner
            >
            <div v-for="f in selected.findings" :key="f.id" class="ra-finding">
              <div class="cr-inline">
                <CrBadge :tone="tone[f.severity]">{{ f.severity }}</CrBadge>
                <span class="cr-text-strong">{{ f.title }}</span>
              </div>
              <p class="cr-text-secondary cr-text-sm ra-finding__text">{{ f.detail }}</p>
              <p class="cr-text-sm ra-finding__text"><strong>Fix:</strong> {{ f.fix }}</p>
            </div>
          </div>
        </CrCard>

        <CrCard title="Firewall">
          <div class="cr-card__section cr-stack">
            <div v-if="report" class="cr-text-secondary cr-text-sm">
              <template v-if="!report.firewall.available">ufw is not installed.</template>
              <template v-else>
                ufw is <strong>{{ report.firewall.active ? 'on' : 'off' }}</strong>
                <template v-if="report.firewall.defaultIncoming">
                  · incoming by default: {{ report.firewall.defaultIncoming }}</template
                >
              </template>
              <template v-if="selected.firewallAppliedAt">
                · rules applied {{ when(selected.firewallAppliedAt) }}</template
              >
            </div>
            <details v-if="report?.firewall.rules.length">
              <summary class="cr-text-sm">Rules on the server now</summary>
              <pre class="ra-json">{{ report.firewall.rules.join('\n') }}</pre>
            </details>
            <p class="cr-text-sm cr-text-secondary ra-finding__text">
              Rules RootAdmin manages. Applying replaces them, keeps rules added by hand, opens SSH
              ({{ report?.ssh.ports.join(', ') || '22' }}) and denies other incoming traffic.
            </p>
            <div v-if="!rules.length" class="cr-text-secondary cr-text-sm">
              No managed rules. Only SSH will be open.
            </div>
            <div v-for="(r, i) in rules" :key="i" class="ra-fw-rule">
              <select v-model="r.action" class="cr-select" :aria-label="`Rule ${i + 1} action`">
                <option value="allow">Allow</option>
                <option value="deny">Deny</option>
              </select>
              <input
                v-model.number="r.port"
                type="number"
                min="1"
                max="65535"
                class="cr-input"
                :aria-label="`Rule ${i + 1} port`"
              />
              <select v-model="r.proto" class="cr-select" :aria-label="`Rule ${i + 1} protocol`">
                <option value="tcp">TCP</option>
                <option value="udp">UDP</option>
              </select>
              <input
                v-model="r.from"
                class="cr-input"
                maxlength="50"
                placeholder="any, IP or CIDR"
                :aria-label="`Rule ${i + 1} from`"
              />
              <CrButton size="sm" variant="plain" @click="rules.splice(i, 1)">Remove</CrButton>
            </div>
            <div class="cr-inline">
              <CrButton size="sm" @click="addRule()">Add rule</CrButton>
              <CrButton size="sm" @click="addWeb">Allow web (80, 443)</CrButton>
              <CrButton size="sm" variant="primary" @click="apply">Apply rules</CrButton>
            </div>
          </div>
        </CrCard>

        <CrCard title="Edge protection">
          <div class="cr-card__section cr-stack">
            <p class="cr-text-sm cr-text-secondary ra-finding__text">
              Filters requests to each domain in Caddy, before they reach the app. Rate limits block
              an address for a while when it sends too many requests a minute; addresses stay on the
              server.
            </p>
            <div v-if="!selected.domains.length" class="cr-text-secondary cr-text-sm">
              No domains on this server yet.
            </div>
            <div v-for="d in selected.domains" :key="d.hostname" class="ra-mcp-tool__head">
              <div>
                <span class="cr-text-strong">{{ d.hostname }}</span>
                <div class="cr-text-muted cr-text-sm">
                  {{ d.active ? summary(d.protection) : 'Not protected' }}
                </div>
              </div>
              <span class="cr-inline">
                <CrBadge :tone="d.active ? 'success' : undefined">{{
                  d.active ? 'Protected' : 'Off'
                }}</CrBadge>
                <CrButton size="sm" @click="editDomain(d)">Edit</CrButton>
              </span>
            </div>
            <form v-if="editing" class="cr-stack ra-protect-form" @submit.prevent="saveProtection">
              <div class="cr-text-strong">Protect {{ editing }}</div>
              <div class="ra-protect-grid">
                <div class="cr-field">
                  <label class="cr-field__label" for="p-deny">Deny addresses</label>
                  <textarea
                    id="p-deny"
                    v-model="pform.denyIps"
                    class="cr-input cr-mono"
                    rows="3"
                    placeholder="203.0.113.5&#10;198.51.100.0/24"
                  />
                </div>
                <div class="cr-field">
                  <label class="cr-field__label" for="p-allow">Only allow addresses</label>
                  <textarea
                    id="p-allow"
                    v-model="pform.allowIps"
                    class="cr-input cr-mono"
                    rows="3"
                    placeholder="Empty: everyone"
                  />
                </div>
              </div>
              <div class="cr-field">
                <label class="cr-field__label" for="p-paths">Blocked paths (404)</label>
                <textarea
                  id="p-paths"
                  v-model="pform.blockPaths"
                  class="cr-input cr-mono"
                  rows="3"
                  placeholder="/.env&#10;/.git/*"
                />
                <div>
                  <CrButton size="sm" variant="plain" @click="addProbes"
                    >Add common probe paths</CrButton
                  >
                </div>
              </div>
              <div class="ra-protect-grid">
                <div class="cr-field">
                  <label class="cr-field__label" for="p-rate">Rate limit (requests a minute)</label>
                  <input
                    id="p-rate"
                    v-model.number="pform.rateLimit"
                    type="number"
                    min="0"
                    max="100000"
                    class="cr-input"
                  />
                  <div class="cr-field__help">0 turns it off.</div>
                </div>
                <div class="cr-field">
                  <label class="cr-field__label" for="p-ban">Block for (minutes)</label>
                  <input
                    id="p-ban"
                    v-model.number="pform.banMinutes"
                    type="number"
                    min="1"
                    max="1440"
                    class="cr-input"
                  />
                </div>
                <div class="cr-field">
                  <label class="cr-field__label" for="p-body">Max request size (MB)</label>
                  <input
                    id="p-body"
                    v-model.number="pform.maxBodyMb"
                    type="number"
                    min="0"
                    max="1024"
                    class="cr-input"
                  />
                  <div class="cr-field__help">0 means no limit.</div>
                </div>
              </div>
              <label class="cr-switch">
                <input v-model="pform.securityHeaders" type="checkbox" />
                <span>Security headers (HSTS, nosniff, frame and referrer policy)</span>
              </label>
              <div class="cr-inline">
                <CrButton type="submit" variant="primary" size="sm">Save and apply</CrButton>
                <CrButton size="sm" variant="plain" @click="editing = null">Cancel</CrButton>
              </div>
            </form>
            <div>
              <CrButton
                size="sm"
                variant="plain"
                @click="op('server.edge.bans', { serverId: selected.id })"
                >See addresses blocked now</CrButton
              >
            </div>
          </div>
        </CrCard>

        <CrCard v-if="report" title="SSH">
          <div class="cr-card__section cr-stack">
            <CrBanner v-if="report.ssh.error" tone="info">{{ report.ssh.error }}</CrBanner>
            <dl v-else class="ra-kv">
              <template v-for="(label, key) in sshLabels" :key="key">
                <template v-if="report.ssh.settings[key]">
                  <dt>{{ label }}</dt>
                  <dd class="cr-mono">{{ report.ssh.settings[key] }}</dd>
                </template>
              </template>
              <dt>Ports</dt>
              <dd class="cr-mono">{{ report.ssh.ports.join(', ') }}</dd>
            </dl>
            <div class="cr-text-sm">
              Last 24 hours: <strong>{{ report.logins.failed }}</strong> failed logins,
              <strong>{{ report.logins.invalidUsers }}</strong> unknown users,
              <strong>{{ report.logins.accepted.length }}</strong> successful.
            </div>
            <div v-if="report.logins.topFailing.length" class="cr-table-wrap">
              <table class="cr-table">
                <thead>
                  <tr>
                    <th>Failing from</th>
                    <th>Attempts</th>
                    <th></th>
                  </tr>
                </thead>
                <tbody>
                  <tr v-for="s in report.logins.topFailing" :key="s.ip">
                    <td class="cr-mono">{{ s.ip }}</td>
                    <td>{{ s.count }}</td>
                    <td class="ra-actions">
                      <CrButton size="sm" variant="plain" @click="block(s.ip)"
                        >Block SSH from it</CrButton
                      >
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
            <div v-if="report.logins.accepted.length" class="cr-table-wrap">
              <table class="cr-table">
                <thead>
                  <tr>
                    <th>Logged in</th>
                    <th>From</th>
                    <th>With</th>
                    <th>When</th>
                  </tr>
                </thead>
                <tbody>
                  <tr v-for="(l, i) in report.logins.accepted" :key="i">
                    <td>{{ l.user }}</td>
                    <td class="cr-mono">{{ l.from }}</td>
                    <td>{{ l.method }}</td>
                    <td class="cr-text-sm">{{ l.time }}</td>
                  </tr>
                </tbody>
              </table>
            </div>
          </div>
        </CrCard>

        <CrCard v-if="report" title="Package updates">
          <div class="cr-card__section cr-stack">
            <CrBanner v-if="report.updates.error" tone="info">{{ report.updates.error }}</CrBanner>
            <template v-else>
              <div class="cr-text-sm">
                <strong>{{ report.updates.pending }}</strong> updates waiting, of which
                <strong>{{ report.updates.security }}</strong> fix security issues.
                <template v-if="report.updates.rebootRequired"> A reboot is needed.</template>
              </div>
              <div v-if="report.updates.securityPackages.length" class="cr-inline ra-wrap-line">
                <code
                  v-for="p in report.updates.securityPackages"
                  :key="p"
                  class="cr-mono cr-text-sm"
                  >{{ p }}</code
                >
              </div>
            </template>
          </div>
        </CrCard>
      </div>

      <CrCard title="Servers">
        <div class="cr-table-wrap">
          <table class="cr-table">
            <thead>
              <tr>
                <th>Server</th>
                <th>Score</th>
              </tr>
            </thead>
            <tbody>
              <tr
                v-for="s in servers"
                :key="s.id"
                :class="{ 'ra-row-selected': s.id === selected.id }"
              >
                <td>
                  <Link route="security.index" :qs="{ server: s.id }">{{ s.name }}</Link>
                  <div class="cr-text-muted cr-text-sm">
                    {{ s.scannedAt ? `scanned ${when(s.scannedAt)}` : 'not scanned' }}
                  </div>
                  <div v-if="s.critical || s.warnings" class="cr-text-muted cr-text-sm">
                    {{ s.critical }} critical, {{ s.warnings }}
                    {{ s.warnings === 1 ? 'warning' : 'warnings' }}
                  </div>
                </td>
                <td>
                  <CrBadge v-if="s.score !== null" :tone="scoreTone(s.score)">{{
                    s.score
                  }}</CrBadge>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </CrCard>
    </div>

    <CrCard title="App dependencies and images" class="ra-section-gap">
      <template #actions>
        <label class="cr-switch">
          <input
            type="checkbox"
            :checked="scanBuilds"
            @change="op('security.scanning.set', { scanBuilds: !scanBuilds })"
          />
          <span>Check automatically</span>
        </label>
      </template>
      <div class="cr-card__section cr-stack">
        <p class="cr-text-secondary cr-text-sm" style="margin: 0">
          Each build lists the packages in the repo's lockfiles and in the image's operating system
          (Debian, Ubuntu or Alpine), without running anything. A check sends only package names and
          versions to the
          <a href="https://osv.dev" target="_blank" rel="noopener noreferrer">OSV database</a>.
          Automatic checks run after every build and daily for what is live in production.
        </p>
        <div v-if="!projects.length" class="cr-text-secondary">No projects yet.</div>
      </div>
      <div v-if="projects.length" class="cr-table-wrap">
        <table class="cr-table">
          <thead>
            <tr>
              <th>Project</th>
              <th>Known vulnerabilities</th>
              <th>Checked</th>
              <th><span class="cr-sr-only">Actions</span></th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="p in projects" :key="p.id">
              <td>
                <Link route="projects.show" :params="{ id: p.id }">{{ p.name }}</Link>
                <div class="cr-text-muted cr-text-sm">
                  {{ p.build ? `build #${p.build.number}` : 'no build yet' }}
                  <template v-if="p.packages !== null"> · {{ p.packages }} packages</template>
                </div>
              </td>
              <td>
                <VulnCounts v-if="p.counts" :counts="p.counts" />
                <span v-else-if="p.build && !p.build.hasInventory" class="cr-text-muted cr-text-sm"
                  >Build again to list its packages</span
                >
                <span v-else class="cr-text-muted cr-text-sm">Not checked</span>
              </td>
              <td class="cr-text-sm">{{ p.scannedAt ? when(p.scannedAt) : '' }}</td>
              <td>
                <div class="cr-inline ra-secret-actions">
                  <Link
                    v-if="p.build && p.counts"
                    route="security.build"
                    :params="{ id: p.build.id }"
                    class="cr-btn cr-btn--sm cr-btn--plain"
                    >Details</Link
                  >
                  <CrButton
                    v-if="p.build?.hasInventory"
                    size="sm"
                    @click="op('project.scan', { projectId: p.id, buildId: p.build.id })"
                    >Check now</CrButton
                  >
                </div>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </CrCard>

    <CrCard title="Agent connections" class="ra-section-gap">
      <template #actions>
        <label class="cr-switch">
          <input
            type="checkbox"
            :checked="agentMtls.required"
            :disabled="!agentMtls.url && !agentMtls.required"
            @change="op('security.agent_mtls.set', { required: !agentMtls.required })"
          />
          <span>Require mutual TLS</span>
        </label>
      </template>
      <div class="cr-card__section cr-stack">
        <p class="cr-text-secondary cr-text-sm" style="margin: 0">
          With mutual TLS, each agent proves itself with a private key that never leaves its server,
          on top of its credential, and checks that it is talking to this panel. Agents switch on
          their own once the listener is on.
        </p>
        <CrBanner v-if="!agentMtls.url" tone="info">
          Mutual TLS is off. Set <code>AGENT_MTLS_PORT</code> (for example 8443), open that port to
          your servers and restart the panel.
        </CrBanner>
        <template v-else>
          <div class="cr-kv">
            <span class="cr-kv__key">Agents dial</span
            ><span class="cr-mono">{{ agentMtls.url }}</span>
          </div>
          <div class="cr-kv">
            <span class="cr-kv__key">Panel key pin</span
            ><span class="cr-mono cr-text-sm">{{ agentMtls.pin?.slice(0, 32) }}…</span>
          </div>
          <div class="cr-kv">
            <span class="cr-kv__key">Using it</span
            ><span>{{ mtlsCount }} of {{ agentMtls.servers.length }} servers</span>
          </div>
        </template>
      </div>
      <div v-if="agentMtls.servers.length" class="cr-table-wrap">
        <table class="cr-table">
          <thead>
            <tr>
              <th>Server</th>
              <th>Connection</th>
              <th>Certificate expires</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="s in agentMtls.servers" :key="s.id">
              <td>
                <Link route="servers.show" :params="{ id: s.id }">{{ s.name }}</Link>
              </td>
              <td>
                <CrBadge :tone="s.mtls ? 'success' : agentMtls.required ? 'critical' : 'warning'">{{
                  s.mtls ? 'Mutual TLS' : agentMtls.required ? 'Refused: token only' : 'Token only'
                }}</CrBadge>
              </td>
              <td class="cr-text-secondary">{{ s.expiresAt ? when(s.expiresAt) : '—' }}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </CrCard>
  </AppLayout>
</template>
