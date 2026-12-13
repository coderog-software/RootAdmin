<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { Head, router } from '@inertiajs/vue3'
import { Link } from '@adonisjs/inertia/vue'
import { CrBadge, CrBanner, CrButton, CrCard, CrEmptyState } from '@rootadmin/ui'
import AppLayout from '~/layouts/app_layout.vue'
import { type Json, when } from '~/operations'
import { urlFor } from '~/client'

type Severity = 'critical' | 'warning' | 'info'
type Finding = { id: string; severity: Severity; title: string; detail: string; fix: string }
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
  } | null
}>()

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
  </AppLayout>
</template>
