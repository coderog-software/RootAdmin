<script setup lang="ts">
import { computed, reactive, ref } from 'vue'
import { Head, router } from '@inertiajs/vue3'
import { Link } from '@adonisjs/inertia/vue'
import { CrBadge, CrBanner, CrButton, CrCard, CrEmptyState } from '@rootadmin/ui'
import AppLayout from '~/layouts/app_layout.vue'
import { urlFor } from '~/client'
import { type Json, when } from '~/operations'
import { type MailSettings, type ServerChecks, domainStatus, serverChecks } from '~/email'

type MailServer = {
  id: string
  serverId: string
  server: string
  hostname: string
  status: string
  lastError: string | null
  checks: ServerChecks | null
  latest: string | null
  /** The connected DNS provider that has its name. */
  dns: string | null
  settings: MailSettings
}
const props = defineProps<{
  mailServers: MailServer[]
  domains: {
    id: string
    name: string
    status: string
    lastError: string | null
    hostname: string
    mailboxes: number
  }[]
  servers: { id: string; name: string; allowed: boolean }[]
}>()

const op = (name: string, input: Record<string, Json>) =>
  router.post(urlFor('operations.store'), { name, input })

const running = computed(() => props.mailServers.filter((m) => m.status !== 'off'))
const allowed = computed(() => props.servers.filter((s) => s.allowed))
const statusView: Record<string, { text: string; tone?: 'success' | 'critical' | 'attention' }> = {
  active: { text: 'Running', tone: 'success' },
  installing: { text: 'Setting up', tone: 'attention' },
  error: { text: 'Needs attention', tone: 'critical' },
  off: { text: 'Off' },
}
const outdated = (m: MailServer) =>
  Boolean(m.latest && m.checks?.engine?.version && m.checks.engine.version !== m.latest)
const install = (m: MailServer) =>
  op('mail.server.install', { serverId: m.serverId, hostname: m.hostname })

const stopping = ref<string | null>(null)
function stop(m: MailServer) {
  if (stopping.value !== m.id) stopping.value = m.id
  else op('mail.server.stop', { serverId: m.serverId })
}

const fixing = ref<string | null>(null)
function fixName(m: MailServer) {
  if (fixing.value !== m.id) fixing.value = m.id
  else op('dns.records.replace', { domain: m.hostname, record: 'a' })
}

const setup = reactive({ serverId: allowed.value[0]?.id ?? '', hostname: '', address: '' })
function turnOn() {
  const input: Record<string, Json> = {
    serverId: setup.serverId,
    hostname: setup.hostname.trim(),
  }
  if (setup.address.trim()) input.address = setup.address.trim()
  op('mail.server.install', input)
}
const add = reactive({ serverId: running.value[0]?.serverId ?? '', domain: '' })
</script>

<template>
  <Head title="Email" />
  <AppLayout title="Email">
    <div class="cr-page-header">
      <div>
        <h1 class="cr-h1">Email <CrBadge tone="attention">Beta</CrBadge></h1>
        <div class="cr-page-header__meta ra-wrap-line">
          Mailboxes on your own servers, in the browser and in any mail app.
        </div>
      </div>
    </div>

    <CrBanner tone="warning" class="ra-gap">
      RootAdmin backups do not include mail yet. Until they do, keep a copy of
      <code class="cr-mono">/var/lib/rootadmin/mail</code> with your provider's snapshots.
    </CrBanner>

    <div class="ra-ops-grid">
      <div class="cr-stack cr-stack--loose">
        <CrCard title="Mail domains">
          <div v-if="domains.length" class="cr-table-wrap">
            <table class="cr-table ra-mail-table">
              <thead>
                <tr>
                  <th>Domain</th>
                  <th>Status</th>
                  <th class="is-num">Mailboxes</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="d in domains" :key="d.id">
                  <td>
                    <Link route="email.show" :params="{ id: d.id }" class="cr-text-strong">{{
                      d.name
                    }}</Link>
                    <div class="cr-text-muted cr-text-sm">{{ d.hostname }}</div>
                    <div v-if="d.lastError" class="ra-text-critical cr-text-sm ra-wrap-line">
                      {{ d.lastError }}
                    </div>
                  </td>
                  <td>
                    <CrBadge :tone="domainStatus(d.status).tone" dot>{{
                      domainStatus(d.status).text
                    }}</CrBadge>
                  </td>
                  <td class="is-num">{{ d.mailboxes }}</td>
                </tr>
              </tbody>
            </table>
          </div>
          <div v-else class="cr-card__section">
            <CrEmptyState title="No mail domains yet" icon="mail" center>{{
              running.length
                ? 'Add a domain to create mailboxes on it.'
                : 'Turn on email for a server first.'
            }}</CrEmptyState>
          </div>
        </CrCard>

        <CrCard v-for="m in mailServers" :key="m.id" :title="m.hostname">
          <template #actions>
            <Link
              v-if="m.status !== 'off'"
              route="email.server"
              :params="{ id: m.id }"
              class="cr-btn cr-btn--sm"
              >Outgoing mail and settings</Link
            >
          </template>
          <div class="cr-card__section cr-stack">
            <div class="cr-inline">
              <CrBadge :tone="statusView[m.status]?.tone" dot>{{
                statusView[m.status]?.text ?? m.status
              }}</CrBadge>
              <span class="cr-text-secondary"
                >on {{ m.server
                }}<template v-if="m.checks?.engine?.version"
                  >, Stalwart {{ m.checks.engine.version }}</template
                ></span
              >
            </div>
            <CrBanner v-if="m.lastError" tone="critical">{{ m.lastError }}</CrBanner>
            <CrBanner v-if="outdated(m)" tone="info">
              Stalwart {{ m.latest }} is ready to install. Mail stops for a few seconds, and the old
              version comes back if the new one does not start.
            </CrBanner>
            <p v-if="m.settings.webmail && m.status !== 'off'" style="margin: 0">
              Webmail:
              <a :href="`https://${m.hostname}`" target="_blank" rel="noopener"
                >https://{{ m.hostname }}</a
              >
            </p>
            <p v-if="m.status === 'off'" class="cr-text-secondary" style="margin: 0">
              Email is off. All mail and settings are kept.
            </p>
          </div>
          <div v-if="m.checks && m.status !== 'off'" class="cr-table-wrap">
            <table class="cr-table ra-mail-table">
              <tbody>
                <tr
                  v-for="c in serverChecks(m.hostname, m.checks, m.settings.relay?.host)"
                  :key="c.label"
                >
                  <td class="cr-text-strong">{{ c.label }}</td>
                  <td>
                    <CrBadge :tone="c.tone">{{ c.text }}</CrBadge>
                  </td>
                  <td class="cr-text-sm cr-text-secondary">
                    {{ c.detail }}
                    <div v-if="c.label === 'DNS name' && m.dns">
                      <CrButton
                        v-if="m.checks.dns.a.state === 'missing'"
                        size="sm"
                        @click="op('dns.records.add', { domain: m.hostname })"
                        >Add it at {{ m.dns }}</CrButton
                      >
                      <CrButton
                        v-if="m.checks.dns.a.state === 'wrong'"
                        size="sm"
                        @click="fixName(m)"
                        >{{
                          fixing === m.id
                            ? 'Replaces what is there now: click again'
                            : `Change it at ${m.dns}`
                        }}</CrButton
                      >
                    </div>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
          <div class="cr-card__section cr-inline">
            <template v-if="m.status === 'off'">
              <CrButton variant="primary" @click="install(m)">Turn on again</CrButton>
            </template>
            <template v-else>
              <CrButton v-if="outdated(m)" variant="primary" @click="install(m)">Update</CrButton>
              <CrButton
                v-else-if="m.status === 'error' || m.status === 'installing'"
                variant="primary"
                @click="install(m)"
                >Set up again</CrButton
              >
              <CrButton @click="op('mail.server.check', { serverId: m.serverId })"
                >Check now</CrButton
              >
              <CrButton variant="plain" @click="stop(m)">{{
                stopping === m.id ? 'Stops mail for every domain: click again' : 'Turn off'
              }}</CrButton>
              <span v-if="m.checks" class="cr-text-muted cr-text-sm"
                >Checked {{ when(m.checks.checkedAt) }}</span
              >
            </template>
          </div>
        </CrCard>
      </div>

      <div class="cr-stack cr-stack--loose">
        <CrCard v-if="running.length" title="Add a mail domain">
          <form
            class="cr-card__section cr-stack"
            @submit.prevent="
              op('mail.domain.add', { serverId: add.serverId, domain: add.domain.trim() })
            "
          >
            <div class="cr-field">
              <label class="cr-field__label" for="mail-domain">Domain</label>
              <input
                id="mail-domain"
                v-model="add.domain"
                class="cr-input"
                placeholder="example.com"
                maxlength="253"
                autocomplete="off"
                required
              />
              <div class="cr-field__help">
                You get the DNS records next. Nothing changes for this domain until you add them.
              </div>
            </div>
            <div v-if="running.length > 1" class="cr-field">
              <label class="cr-field__label" for="mail-domain-server">Mail server</label>
              <select id="mail-domain-server" v-model="add.serverId" class="cr-select">
                <option v-for="m in running" :key="m.id" :value="m.serverId">
                  {{ m.hostname }}
                </option>
              </select>
            </div>
            <div>
              <CrButton type="submit" variant="primary" :disabled="!add.domain.trim()"
                >Add domain</CrButton
              >
            </div>
          </form>
        </CrCard>

        <CrCard v-if="servers.length" title="Turn on email for a server">
          <form v-if="allowed.length" class="cr-card__section cr-stack" @submit.prevent="turnOn">
            <p class="cr-text-secondary" style="margin: 0">
              Installs a mail server. It needs about 512 MB of memory: 2 GB in total is a good
              start.
            </p>
            <div class="cr-field">
              <label class="cr-field__label" for="mail-server">Server</label>
              <select id="mail-server" v-model="setup.serverId" class="cr-select">
                <option v-for="s in allowed" :key="s.id" :value="s.id">{{ s.name }}</option>
              </select>
            </div>
            <div class="cr-field">
              <label class="cr-field__label" for="mail-hostname">Mail server name</label>
              <input
                id="mail-hostname"
                v-model="setup.hostname"
                class="cr-input"
                placeholder="mail.example.com"
                maxlength="253"
                autocomplete="off"
                required
              />
              <div class="cr-field__help">
                Point its DNS A record at the server first. All your mail domains use this one name.
              </div>
            </div>
            <div class="cr-field">
              <label class="cr-field__label" for="mail-address">Public IPv4 address</label>
              <input
                id="mail-address"
                v-model="setup.address"
                class="cr-input"
                placeholder="Found automatically"
                maxlength="15"
                autocomplete="off"
              />
            </div>
            <div>
              <CrButton
                type="submit"
                variant="primary"
                :disabled="!setup.serverId || !setup.hostname.trim()"
                >Turn on email</CrButton
              >
            </div>
          </form>
          <div v-else class="cr-card__section">
            <p class="cr-text-secondary" style="margin: 0">
              No other server allows email. A server needs a current agent and Caddy, and
              <code class="cr-mono">"mail": {"manage": true}</code> in
              <code class="cr-mono">/etc/rootadmin/agent.json</code>. New installs have it. Restart
              the agent after you add it.
            </p>
          </div>
        </CrCard>
      </div>
    </div>
  </AppLayout>
</template>
