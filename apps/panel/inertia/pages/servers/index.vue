<script setup lang="ts">
import { computed, reactive } from 'vue'
import { Head, router } from '@inertiajs/vue3'
import { Form, Link } from '@adonisjs/inertia/vue'
import { CrBadge, CrButton, CrCard, CrEmptyState } from '@rootadmin/ui'
import AppLayout from '~/layouts/app_layout.vue'
import { type ServerView, ago, statusTone, usage } from '~/servers'
import { urlFor } from '~/client'

const props = defineProps<{
  servers: ServerView[]
  canManage: boolean
  registry: { host: string; serverId: string | null } | null
}>()

// The WireGuard mesh between servers and the private registry on it (M16).
const meshed = computed(() => props.servers.filter((s) => s.meshIp))
const outside = computed(() => props.servers.filter((s) => !s.meshIp && s.enrolledAt))
const join = reactive({ serverId: '', endpoint: '' })
const reg = reactive({ serverId: '' })
const op = (name: string, input: Record<string, string>) =>
  router.post(urlFor('operations.store'), { name, input })
function joinMesh() {
  op('fleet.mesh.join', {
    serverId: join.serverId,
    ...(join.endpoint.trim() ? { endpoint: join.endpoint.trim() } : {}),
  })
}
const pct = (v: number | null) => (v === null ? '—' : `${v}%`)
</script>

<template>
  <Head title="Servers" />
  <AppLayout title="Servers">
    <div class="cr-page-header">
      <div>
        <h1 class="cr-h1">Servers</h1>
        <div class="cr-page-header__meta">
          Servers running the RootAdmin agent. Agents only dial out; no ports are opened.
        </div>
      </div>
    </div>

    <div class="cr-stack cr-stack--loose">
      <CrCard>
        <div v-if="servers.length" class="cr-table-wrap">
          <table class="cr-table">
            <thead>
              <tr>
                <th>Name</th>
                <th>Status</th>
                <th>System</th>
                <th class="is-num">Load</th>
                <th class="is-num">Memory</th>
                <th class="is-num">Disk</th>
                <th>Last seen</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="s in servers" :key="s.id">
                <td>
                  <Link
                    route="servers.show"
                    :params="{ id: s.id }"
                    class="cr-link cr-text-strong"
                    >{{ s.name }}</Link
                  >
                  <div class="cr-text-muted">{{ s.hostname ?? 'Not enrolled yet' }}</div>
                </td>
                <td>
                  <CrBadge :tone="statusTone[s.status]" dot>{{ s.status }}</CrBadge>
                </td>
                <td class="cr-text-secondary">
                  {{ s.os ?? '—' }}<span v-if="s.arch"> · {{ s.arch }}</span>
                </td>
                <td class="is-num">{{ usage(s.metrics).load ?? '—' }}</td>
                <td class="is-num">{{ pct(usage(s.metrics).mem) }}</td>
                <td class="is-num">{{ pct(usage(s.metrics).disk) }}</td>
                <td class="cr-text-secondary">{{ ago(s.lastSeenAt) }}</td>
              </tr>
            </tbody>
          </table>
        </div>
        <div v-else class="cr-card__section">
          <CrEmptyState title="No servers yet" icon="server">
            Add a server, then run the one-line command it shows on that server.
          </CrEmptyState>
        </div>
      </CrCard>

      <CrCard title="Mesh and registry">
        <div class="cr-card__section cr-stack">
          <p class="cr-text-secondary cr-text-sm" style="margin: 0">
            Servers in the mesh reach each other over WireGuard on private 10.88.0.x addresses, so
            one project can run copies on several of them. One mesh server runs a private image
            registry that only mesh servers with a certificate from this panel can use. Each server
            needs wireguard-tools and <span class="cr-mono">"fleet": {"enabled": true}</span> in its
            agent config, and the WireGuard UDP port open between servers.
          </p>
          <div v-if="meshed.length" class="cr-table-wrap">
            <table class="cr-table">
              <thead>
                <tr>
                  <th>Server</th>
                  <th>Mesh address</th>
                  <th>Endpoint</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="s in meshed" :key="s.id">
                  <td class="cr-text-strong">{{ s.name }}</td>
                  <td class="cr-mono">{{ s.meshIp }}</td>
                  <td class="cr-mono">{{ s.meshEndpoint }}</td>
                  <td>
                    <CrBadge v-if="registry?.serverId === s.id" tone="info">Registry</CrBadge>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
          <p v-else class="cr-text-secondary" style="margin: 0">No servers in the mesh yet.</p>
          <p class="cr-text-sm" style="margin: 0">
            Registry:
            <span v-if="registry" class="cr-mono">{{ registry.host }}</span>
            <span v-else class="cr-text-secondary">not set up</span>
          </p>
        </div>
        <form
          v-if="canManage && outside.length"
          class="cr-card__section ra-form"
          @submit.prevent="joinMesh"
        >
          <div class="cr-field">
            <label class="cr-field__label" for="mesh-server">Join a server</label>
            <select id="mesh-server" v-model="join.serverId" class="cr-select" required>
              <option value="" disabled>Choose a server</option>
              <option v-for="s in outside" :key="s.id" :value="s.id">{{ s.name }}</option>
            </select>
          </div>
          <div class="cr-field">
            <label class="cr-field__label" for="mesh-endpoint">Endpoint (optional)</label>
            <input
              id="mesh-endpoint"
              v-model="join.endpoint"
              class="cr-input cr-mono"
              placeholder="e.g. 203.0.113.7:51888"
              maxlength="21"
            />
            <div class="cr-field__help">
              Public IPv4 and UDP port other servers reach it on. Default: the address its agent
              connects from, port 51888.
            </div>
          </div>
          <div>
            <CrButton type="submit" :disabled="!join.serverId">Join the mesh</CrButton>
          </div>
        </form>
        <form
          v-if="canManage && meshed.length"
          class="cr-card__section ra-form"
          @submit.prevent="op('fleet.registry.setup', { serverId: reg.serverId })"
        >
          <div class="cr-field">
            <label class="cr-field__label" for="registry-server">{{
              registry ? 'Move or renew the registry' : 'Set up the registry on'
            }}</label>
            <select id="registry-server" v-model="reg.serverId" class="cr-select" required>
              <option value="" disabled>Choose a mesh server</option>
              <option v-for="s in meshed" :key="s.id" :value="s.id">{{ s.name }}</option>
            </select>
          </div>
          <div>
            <CrButton type="submit" :disabled="!reg.serverId">{{
              registry ? 'Run registry setup again' : 'Set up the registry'
            }}</CrButton>
          </div>
        </form>
      </CrCard>

      <CrCard v-if="canManage" title="Add a server">
        <div class="cr-card__section">
          <Form v-slot="{ processing, errors }" route="servers.store" class="ra-form">
            <div class="cr-field">
              <label class="cr-field__label" for="server-name">Name</label>
              <input
                id="server-name"
                name="name"
                class="cr-input"
                placeholder="e.g. web-1"
                maxlength="80"
                required
              />
              <p v-if="errors.name" class="cr-field__error">{{ errors.name }}</p>
            </div>
            <div>
              <CrButton type="submit" variant="primary" :loading="processing"
                >Create and get the command</CrButton
              >
            </div>
          </Form>
        </div>
      </CrCard>
    </div>
  </AppLayout>
</template>
