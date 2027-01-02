<script setup lang="ts">
import { ref } from 'vue'
import { Head, router } from '@inertiajs/vue3'
import { Link } from '@adonisjs/inertia/vue'
import { CrBadge, CrButton, CrCard, CrEmptyState } from '@rootadmin/ui'
import AppLayout from '~/layouts/app_layout.vue'
import RunOperation from '~/components/run_operation.vue'
import { urlFor } from '~/client'
import { type CatalogEntry, type Json, when } from '~/operations'

const props = defineProps<{
  domains: {
    id: string
    hostname: string
    upstream: string
    serverId: string
    serverName: string
    status: string
    lastError: string | null
    dns: Record<string, Json> | null
    dnsProvider: string | null
    tls: Record<string, Json> | null
    appliedAt: string | null
  }[]
  /** Null for people who may not use DNS providers. */
  connected: boolean | null
  servers: { id: string; name: string }[]
  catalog: CatalogEntry[]
}>()

const can = (name: string) => props.catalog.some((c) => c.name === name)
const statusTone = { active: 'success', pending: 'attention', error: 'critical' } as const
const run = (name: string, hostname: string) =>
  router.post(urlFor('operations.store'), { name, input: { hostname } })

/** Something else is at the name now, so its record is changed, not added. */
const taken = (d: Record<string, Json> | null) =>
  [d?.a, d?.cname].some((list) => Array.isArray(list) && list.length > 0)
const asked = ref('')
function setRecord(domain: string, exists: boolean) {
  if (exists && asked.value !== domain) {
    asked.value = domain
    return
  }
  router.post(urlFor('operations.store'), {
    name: exists ? 'dns.records.replace' : 'dns.records.add',
    input: exists ? { domain, record: 'a' } : { domain },
  })
}

function dnsLabel(d: Record<string, Json> | null) {
  if (!d) return { text: 'Not checked', tone: undefined }
  if (d.pointsToServer === true) return { text: 'Points here', tone: 'success' as const }
  if (d.addedAt) return { text: 'Added, not seen yet', tone: 'attention' as const }
  if (d.pointsToServer === false) return { text: 'Points elsewhere', tone: 'warning' as const }
  return { text: 'Unknown', tone: undefined }
}
function tlsLabel(t: Record<string, Json> | null) {
  if (!t) return { text: 'Not checked', tone: undefined, detail: '' }
  if (t.error) return { text: 'Error', tone: 'critical' as const, detail: String(t.error) }
  const until = typeof t.notAfter === 'string' ? `until ${when(t.notAfter)}` : ''
  return t.valid
    ? { text: 'Valid', tone: 'success' as const, detail: `${t.issuer ?? ''} ${until}`.trim() }
    : { text: 'Not trusted', tone: 'warning' as const, detail: `${t.issuer ?? ''} ${until}`.trim() }
}
</script>

<template>
  <Head title="Domains" />
  <AppLayout title="Domains">
    <div class="cr-page-header">
      <div>
        <h1 class="cr-h1">Domains</h1>
        <div class="cr-page-header__meta">
          Custom domains served by Caddy on your servers, with certificates issued and renewed
          automatically.
          <template v-if="connected === false">
            <Link route="connections.index">Connect your DNS provider</Link> to have their records
            added for you.
          </template>
        </div>
      </div>
    </div>

    <div class="ra-ops-grid">
      <CrCard>
        <div v-if="domains.length" class="cr-table-wrap">
          <table class="cr-table">
            <thead>
              <tr>
                <th>Domain</th>
                <th>Status</th>
                <th>DNS</th>
                <th>TLS</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="d in domains" :key="d.id">
                <td>
                  <span class="cr-text-strong">{{ d.hostname }}</span>
                  <div class="cr-text-muted">
                    {{ d.serverName }} → <span class="cr-mono">{{ d.upstream }}</span>
                  </div>
                  <div v-if="d.lastError" class="cr-text-muted ra-wrap-line">{{ d.lastError }}</div>
                </td>
                <td>
                  <CrBadge :tone="statusTone[d.status as keyof typeof statusTone]" dot>{{
                    d.status
                  }}</CrBadge>
                </td>
                <td>
                  <CrBadge :tone="dnsLabel(d.dns).tone">{{ dnsLabel(d.dns).text }}</CrBadge>
                  <div v-if="d.dnsProvider && d.dns?.pointsToServer !== true">
                    <CrButton size="sm" @click="setRecord(d.hostname, taken(d.dns))">{{
                      asked === d.hostname
                        ? 'Visitors then come here: click again'
                        : `${taken(d.dns) ? 'Change' : 'Add'} record at ${d.dnsProvider}`
                    }}</CrButton>
                  </div>
                </td>
                <td>
                  <CrBadge :tone="tlsLabel(d.tls).tone">{{ tlsLabel(d.tls).text }}</CrBadge>
                  <div class="cr-text-muted ra-wrap-line">{{ tlsLabel(d.tls).detail }}</div>
                </td>
                <td class="is-num">
                  <span class="cr-inline">
                    <CrButton
                      v-if="can('domain.check')"
                      size="sm"
                      @click="run('domain.check', d.hostname)"
                      >Check</CrButton
                    >
                    <CrButton
                      v-if="can('domain.detach')"
                      size="sm"
                      variant="plain"
                      @click="run('domain.detach', d.hostname)"
                      >Detach</CrButton
                    >
                  </span>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
        <div v-else class="cr-card__section">
          <CrEmptyState title="No domains yet" icon="globe">
            Point a domain's DNS at one of your servers, then attach it here.
          </CrEmptyState>
        </div>
      </CrCard>

      <CrCard v-if="can('domain.attach')" title="Attach a domain">
        <div class="cr-card__section">
          <RunOperation
            v-if="servers.length"
            :catalog="catalog.filter((c) => c.name === 'domain.attach')"
            :servers="servers"
          />
          <p v-else class="cr-text-secondary" style="margin: 0">
            Enroll a server first; domains are served by the agent's edge proxy.
          </p>
        </div>
      </CrCard>
    </div>
  </AppLayout>
</template>
