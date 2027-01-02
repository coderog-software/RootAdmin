<script setup lang="ts">
import { reactive, ref } from 'vue'
import { Head, router } from '@inertiajs/vue3'
import { CrBadge, CrBanner, CrButton, CrCard, CrEmptyState } from '@rootadmin/ui'
import AppLayout from '~/layouts/app_layout.vue'
import { type Json, when } from '~/operations'
import { urlFor } from '~/client'

type PluginView = {
  id: string
  slug: string
  name: string
  version: string
  description: string
  url: string
  privateOk: boolean
  enabled: boolean
  scopes: string[]
  events: string[]
  operations: { name: string; title: string; risk: string; minRole: string }[]
  pending: { version: string; operations: string[]; newScopes: string[] } | null
  lastError: string | null
  lastCalledAt: string | null
}

defineProps<{ plugins: PluginView[] }>()

const op = (name: string, input: Record<string, Json>) =>
  router.post(urlFor('operations.store'), { name, input })

const draft = reactive({ url: '', setupCode: '', privateOk: false })
function install() {
  op('plugin.install', {
    url: draft.url.trim(),
    setupCode: draft.setupCode.trim(),
    privateOk: draft.privateOk,
  })
}

const confirming = ref<string | null>(null)
function remove(p: PluginView) {
  if (confirming.value !== p.id) {
    confirming.value = p.id
    return
  }
  op('plugin.remove', { pluginId: p.id })
}

const riskTone = { low: undefined, medium: 'attention', high: 'critical' } as const
const tone = (risk: string) => riskTone[risk as keyof typeof riskTone]
</script>

<template>
  <Head title="Plugins" />
  <AppLayout title="Plugins">
    <div class="cr-page-header">
      <div>
        <h1 class="cr-h1">Plugins</h1>
        <div class="cr-page-header__meta ra-wrap-line">
          A plugin is a small service of its own, in any language. RootAdmin calls it with signed
          requests; its actions become ordinary operations (with roles, approvals and the audit
          trail), and it acts on RootAdmin only as its own AI agent with the scopes you see here.
        </div>
      </div>
    </div>

    <div class="ra-ops-grid">
      <div class="cr-stack cr-stack--loose">
        <CrCard v-if="!plugins.length">
          <div class="cr-card__section">
            <CrEmptyState title="No plugins yet" icon="layers" center
              >Start a plugin built with the plugin SDK, then install it with the
              form.</CrEmptyState
            >
          </div>
        </CrCard>

        <CrCard v-for="p in plugins" :key="p.id" :title="`${p.name} ${p.version}`">
          <template #actions>
            <CrBadge :tone="p.enabled ? 'success' : undefined">{{
              p.enabled ? 'On' : 'Off'
            }}</CrBadge>
          </template>
          <div class="cr-card__section cr-stack">
            <p v-if="p.description" class="cr-text-secondary" style="margin: 0">
              {{ p.description }}
            </p>
            <div class="cr-text-secondary cr-text-sm ra-wrap-line">
              <code class="cr-mono">{{ p.url }}</code>
              <template v-if="p.privateOk"> · private address allowed</template>
              <template v-if="p.lastCalledAt"> · last called {{ when(p.lastCalledAt) }}</template>
            </div>
            <CrBanner v-if="p.lastError" tone="critical">{{ p.lastError }}</CrBanner>
            <CrBanner v-if="p.pending" tone="warning">
              Version {{ p.pending.version }} is waiting for approval ({{
                p.pending.operations.length
              }}
              operations<template v-if="p.pending.newScopes.length"
                >; asks for more scopes: {{ p.pending.newScopes.join(', ') }}, so it needs a fresh
                install</template
              >).
            </CrBanner>
            <div class="cr-text-sm ra-wrap-line">
              Scopes:
              <span class="cr-mono">{{ p.scopes.length ? p.scopes.join(', ') : 'none' }}</span>
              <template v-if="p.events.length">
                · Events: <span class="cr-mono">{{ p.events.join(', ') }}</span></template
              >
            </div>
            <div v-if="!p.operations.length" class="cr-text-secondary cr-text-sm">
              No operations.
            </div>
            <div v-for="o in p.operations" :key="o.name" class="cr-inline ra-wrap-line">
              <span class="cr-text-strong">{{ o.title }}</span>
              <code class="cr-mono cr-text-sm">{{ o.name }}</code>
              <CrBadge :tone="tone(o.risk)">{{ o.risk }} risk</CrBadge>
              <CrBadge v-if="o.minRole === 'admin'" tone="info">admins</CrBadge>
            </div>
            <div class="cr-inline">
              <CrButton size="sm" @click="op('plugin.refresh', { pluginId: p.id })"
                >Check for changes</CrButton
              >
              <CrButton
                v-if="p.pending && !p.pending.newScopes.length"
                size="sm"
                variant="primary"
                @click="op('plugin.approve', { pluginId: p.id })"
                >Approve change</CrButton
              >
              <CrButton
                size="sm"
                variant="plain"
                @click="op('plugin.set', { pluginId: p.id, enabled: !p.enabled })"
                >{{ p.enabled ? 'Turn off' : 'Turn on' }}</CrButton
              >
              <CrButton size="sm" variant="plain" @click="remove(p)">{{
                confirming === p.id ? 'Click again to remove' : 'Remove'
              }}</CrButton>
            </div>
          </div>
        </CrCard>
      </div>

      <CrCard title="Install a plugin">
        <form class="cr-card__section cr-stack" @submit.prevent="install">
          <div class="cr-field">
            <label class="cr-field__label" for="plugin-url">Plugin URL</label>
            <input
              id="plugin-url"
              v-model="draft.url"
              class="cr-input cr-mono"
              maxlength="500"
              placeholder="https://hello.plugins.example.com"
              required
            />
            <div class="cr-field__help">RootAdmin reads its manifest from here first.</div>
          </div>
          <div class="cr-field">
            <label class="cr-field__label" for="plugin-code">Setup code</label>
            <input
              id="plugin-code"
              v-model="draft.setupCode"
              class="cr-input cr-mono"
              maxlength="40"
              autocomplete="off"
              placeholder="ABCD-EFGH-IJKL"
              required
            />
            <div class="cr-field__help">
              The plugin prints it when it starts. RootAdmin sends it the plugin's own token and
              signing secret; you never handle them.
            </div>
          </div>
          <label class="cr-switch">
            <input v-model="draft.privateOk" type="checkbox" />
            <span>It runs on this server or a private network (allows http)</span>
          </label>
          <div>
            <CrButton
              type="submit"
              variant="primary"
              :disabled="!draft.url.trim() || !draft.setupCode.trim()"
              >Install</CrButton
            >
          </div>
        </form>
      </CrCard>
    </div>
  </AppLayout>
</template>
