<script setup lang="ts">
import { computed, reactive, ref } from 'vue'
import { Head, router } from '@inertiajs/vue3'
import { CrBadge, CrBanner, CrButton, CrCard, CrEmptyState } from '@rootadmin/ui'
import AppLayout from '~/layouts/app_layout.vue'
import { urlFor } from '~/client'
import { type Json, when } from '~/operations'

type ConnectionView = {
  id: string
  provider: string
  label: string
  name: string
  auto: boolean
  lastError: string | null
  checkedAt: string | null
  domains: { name: string; active: boolean }[]
}
const props = defineProps<{
  providers: { id: string; label: string; token: string; keyId: string | null; help: string }[]
  connections: ConnectionView[]
}>()

const op = (name: string, input: Record<string, Json>) =>
  router.post(urlFor('operations.store'), { name, input })

const draft = reactive({ id: '', provider: 'cloudflare', keyId: '', token: '', auto: true })
const info = computed(() => props.providers.find((p) => p.id === draft.provider)!)
const editing = computed(() => props.connections.find((c) => c.id === draft.id))
const reset = () =>
  Object.assign(draft, { id: '', provider: 'cloudflare', keyId: '', token: '', auto: true })
function newLogin(c: ConnectionView) {
  Object.assign(draft, { id: c.id, provider: c.provider, keyId: '', token: '', auto: c.auto })
  document.getElementById('dns-token')?.focus()
}
function save() {
  const input: Record<string, Json> = { token: draft.token.trim(), auto: draft.auto }
  if (draft.id) input.connectionId = draft.id
  else input.provider = draft.provider
  if (info.value.keyId) input.keyId = draft.keyId.trim()
  op('connection.set', input)
}
const asked = ref('')
function remove(id: string) {
  if (asked.value === id) op('connection.remove', { connectionId: id })
  else asked.value = id
}
</script>

<template>
  <Head title="Connections" />
  <AppLayout title="Connections">
    <div class="cr-page-header">
      <div>
        <h1 class="cr-h1">Connections</h1>
        <div class="cr-page-header__meta ra-wrap-line">
          Connect your DNS provider, and RootAdmin adds the records that sites and email need.
        </div>
      </div>
    </div>

    <div class="ra-ops-grid">
      <div class="cr-stack cr-stack--loose">
        <CrCard v-if="!connections.length">
          <div class="cr-card__section">
            <CrEmptyState title="No DNS provider yet" icon="globe" center
              >Until then, RootAdmin shows you the records to add by hand.</CrEmptyState
            >
          </div>
        </CrCard>
        <CrCard v-for="c in connections" :key="c.id" :title="c.name">
          <template #actions>
            <CrBadge v-if="c.lastError" tone="critical">Does not work</CrBadge>
            <CrBadge v-else tone="success">Connected</CrBadge>
          </template>
          <div class="cr-card__section cr-stack">
            <CrBanner v-if="c.lastError" tone="critical">{{ c.lastError }}</CrBanner>
            <div class="cr-text-secondary cr-text-sm">
              <template v-if="c.name !== c.label">{{ c.label }}. </template>
              {{
                c.auto
                  ? 'Adds missing records by itself.'
                  : 'Adds records only when you press a button.'
              }}
              <template v-if="c.checkedAt">Checked {{ when(c.checkedAt) }}.</template>
            </div>
            <div class="ra-dns-zones">
              <CrBadge
                v-for="z in c.domains.slice(0, 50)"
                :key="z.name"
                :tone="z.active ? undefined : 'attention'"
                >{{ z.name }}{{ z.active ? '' : ' (not in use yet)' }}</CrBadge
              >
              <span v-if="c.domains.length > 50" class="cr-text-muted cr-text-sm"
                >and {{ c.domains.length - 50 }} more</span
              >
            </div>
            <div v-if="c.domains.some((z) => !z.active)" class="cr-text-muted cr-text-sm">
              "Not in use yet" means that the domain still has other name servers. Change them where
              you bought the domain.
            </div>
            <div class="cr-inline">
              <CrButton size="sm" @click="op('connection.check', { connectionId: c.id })"
                >Check</CrButton
              >
              <CrButton size="sm" @click="newLogin(c)">New login</CrButton>
              <CrButton
                size="sm"
                @click="op('connection.set', { connectionId: c.id, auto: !c.auto })"
                >{{ c.auto ? 'Stop adding by itself' : 'Add records by itself' }}</CrButton
              >
              <CrButton size="sm" variant="plain" @click="remove(c.id)">{{
                asked === c.id ? 'Forgets the login: click again' : 'Disconnect'
              }}</CrButton>
            </div>
          </div>
        </CrCard>
      </div>

      <CrCard :title="editing ? `New login for ${editing.name}` : 'Connect a DNS provider'">
        <form class="cr-card__section cr-stack" autocomplete="off" @submit.prevent="save">
          <div v-if="!editing" class="cr-field">
            <label class="cr-field__label" for="dns-provider">Provider</label>
            <select id="dns-provider" v-model="draft.provider" class="cr-select">
              <option v-for="p in providers" :key="p.id" :value="p.id">{{ p.label }}</option>
            </select>
          </div>
          <p class="cr-text-secondary cr-text-sm" style="margin: 0">{{ info.help }}</p>
          <div v-if="info.keyId" class="cr-field">
            <label class="cr-field__label" for="dns-key">{{ info.keyId }}</label>
            <input
              id="dns-key"
              v-model="draft.keyId"
              class="cr-input"
              maxlength="2048"
              autocomplete="off"
              required
            />
          </div>
          <div class="cr-field">
            <label class="cr-field__label" for="dns-token">{{ info.token }}</label>
            <input
              id="dns-token"
              v-model="draft.token"
              class="cr-input"
              type="password"
              minlength="8"
              maxlength="2048"
              autocomplete="new-password"
              required
            />
            <div class="cr-field__help">Stored encrypted, and never shown again.</div>
          </div>
          <label class="cr-check">
            <input v-model="draft.auto" type="checkbox" /><span
              >Add missing records by itself when a site or mail domain is added</span
            ></label
          >
          <div class="cr-text-muted cr-text-sm">
            A record that exists is never changed without your click.
          </div>
          <div class="cr-inline">
            <CrButton type="submit" variant="primary">{{
              editing ? 'Save login' : 'Connect'
            }}</CrButton>
            <CrButton v-if="editing" @click="reset">Cancel</CrButton>
          </div>
        </form>
      </CrCard>
    </div>
  </AppLayout>
</template>
