<script setup lang="ts">
import { reactive, ref } from 'vue'
import { Head, router } from '@inertiajs/vue3'
import { Link } from '@adonisjs/inertia/vue'
import { CrBadge, CrBanner, CrButton, CrCard, CrEmptyState } from '@rootadmin/ui'
import AppLayout from '~/layouts/app_layout.vue'
import { type Json, when } from '~/operations'
import { urlFor } from '~/client'

type ToolView = {
  name: string
  title: string | null
  description: string
  inputSchema: Record<string, Json>
  state: 'on' | 'off' | 'changed'
}
type ServerView = {
  id: string
  name: string
  url: string
  enabled: boolean
  hasToken: boolean
  serverName: string | null
  lastSyncedAt: string | null
  lastError: string | null
  tools: ToolView[]
}
type CallView = {
  id: string
  server: string
  tool: string
  status: string
  actor: string | null
  createdAt: string
}

defineProps<{ servers: ServerView[]; calls: CallView[] }>()

const op = (name: string, input: Record<string, Json>) =>
  router.post(urlFor('operations.store'), { name, input })

const blank = () => ({
  id: null as string | null,
  name: '',
  url: '',
  token: '',
  clearToken: false,
  enabled: true,
  hasToken: false,
})
const draft = reactive(blank())
const reset = () => Object.assign(draft, blank())

function edit(s: ServerView) {
  Object.assign(draft, {
    id: s.id,
    name: s.name,
    url: s.url,
    token: '',
    clearToken: false,
    enabled: s.enabled,
    hasToken: s.hasToken,
  })
  document.getElementById('mcp-editor')?.scrollIntoView({ behavior: 'smooth' })
}

function save() {
  const input: Record<string, Json> = { name: draft.name, url: draft.url, enabled: draft.enabled }
  if (draft.id) input.serverId = draft.id
  if (draft.token.trim()) input.token = draft.token.trim()
  else if (draft.clearToken) input.clearToken = true
  op('mcp.server.set', input)
}

const toggle = (s: ServerView) =>
  op('mcp.server.set', { serverId: s.id, name: s.name, url: s.url, enabled: !s.enabled })

const confirming = ref<string | null>(null)
function remove(s: ServerView) {
  if (confirming.value !== s.id) {
    confirming.value = s.id
    return
  }
  op('mcp.server.remove', { serverId: s.id })
}

const args = reactive<Record<string, string>>({})
const argErrors = reactive<Record<string, string>>({})
const key = (s: ServerView, t: ToolView) => `${s.id}/${t.name}`
function call(s: ServerView, t: ToolView) {
  const k = key(s, t)
  let parsed: unknown
  try {
    parsed = JSON.parse(args[k]?.trim() || '{}')
  } catch {
    argErrors[k] = 'Arguments must be valid JSON'
    return
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    argErrors[k] = 'Arguments must be a JSON object'
    return
  }
  argErrors[k] = ''
  op('mcp.tool.call', {
    serverId: s.id,
    tool: t.name,
    arguments: parsed as Record<string, Json>,
  })
}

const stateTone = { on: 'success', off: undefined, changed: 'attention' } as const
const stateLabel = { on: 'On', off: 'Off', changed: 'Changed, review again' } as const
const callTone = {
  succeeded: 'success',
  failed: 'critical',
  awaiting_approval: 'attention',
  rejected: 'critical',
  queued: 'info',
  running: 'info',
} as const
const tone = (status: string) => callTone[status as keyof typeof callTone]
</script>

<template>
  <Head title="MCP tools" />
  <AppLayout title="MCP tools">
    <div class="cr-page-header">
      <div>
        <h1 class="cr-h1">MCP tools</h1>
        <div class="cr-page-header__meta ra-wrap-line">
          Connect outside MCP servers, such as an issue tracker or error monitor, and turn on the
          tools you trust. People, runbooks, the copilot and AI agents call them as an ordinary
          high-risk operation, so approvals and the audit trail apply.
        </div>
      </div>
    </div>

    <div class="ra-ops-grid">
      <div class="cr-stack cr-stack--loose">
        <CrCard v-if="!servers.length">
          <div class="cr-card__section">
            <CrEmptyState title="No MCP servers yet" icon="puzzle" center
              >Add one with the form. Its tools start turned off.</CrEmptyState
            >
          </div>
        </CrCard>

        <CrCard v-for="s in servers" :key="s.id" :title="s.name">
          <template #actions>
            <CrBadge :tone="s.enabled ? 'success' : undefined">{{
              s.enabled ? 'On' : 'Off'
            }}</CrBadge>
          </template>
          <div class="cr-card__section cr-stack">
            <div class="cr-text-secondary cr-text-sm ra-wrap-line">
              <code class="cr-mono">{{ s.url }}</code>
              <template v-if="s.serverName"> · {{ s.serverName }}</template>
              <template v-if="s.hasToken"> · token saved</template>
              <template v-if="s.lastSyncedAt"> · tools listed {{ when(s.lastSyncedAt) }}</template>
            </div>
            <CrBanner v-if="s.lastError" tone="critical">{{ s.lastError }}</CrBanner>
            <div v-if="!s.tools.length" class="cr-text-secondary">No tools listed.</div>
            <div v-for="t in s.tools" :key="t.name" class="ra-mcp-tool">
              <div class="ra-mcp-tool__head">
                <div>
                  <span class="cr-text-strong">{{ t.title ?? t.name }}</span>
                  <code class="cr-mono cr-text-sm ra-step-op">{{ t.name }}</code>
                </div>
                <span class="cr-inline">
                  <CrBadge :tone="stateTone[t.state]">{{ stateLabel[t.state] }}</CrBadge>
                  <CrButton
                    size="sm"
                    :variant="t.state === 'on' ? 'plain' : 'secondary'"
                    @click="
                      op('mcp.tool.set', {
                        serverId: s.id,
                        tool: t.name,
                        enabled: t.state !== 'on',
                      })
                    "
                    >{{
                      t.state === 'on'
                        ? 'Turn off'
                        : t.state === 'changed'
                          ? 'Approve again'
                          : 'Turn on'
                    }}</CrButton
                  >
                </span>
              </div>
              <p v-if="t.description" class="cr-text-secondary cr-text-sm ra-mcp-desc">
                {{ t.description }}
              </p>
              <details>
                <summary class="cr-text-sm">Inputs</summary>
                <pre class="ra-json ra-mcp-schema">{{
                  JSON.stringify(t.inputSchema, null, 2)
                }}</pre>
              </details>
              <details v-if="t.state === 'on' && s.enabled">
                <summary class="cr-text-sm">Call it</summary>
                <div class="cr-stack ra-mcp-call">
                  <textarea
                    v-model="args[key(s, t)]"
                    class="cr-input cr-mono ra-step-input"
                    rows="4"
                    spellcheck="false"
                    :aria-label="`Arguments for ${t.name}`"
                    placeholder="{}"
                  />
                  <p v-if="argErrors[key(s, t)]" class="cr-field__error">
                    {{ argErrors[key(s, t)] }}
                  </p>
                  <div>
                    <CrButton size="sm" variant="primary" @click="call(s, t)">Call tool</CrButton>
                  </div>
                </div>
              </details>
            </div>
            <div class="cr-inline">
              <CrButton
                size="sm"
                :disabled="!s.enabled"
                @click="op('mcp.server.refresh', { serverId: s.id })"
                >Refresh tools</CrButton
              >
              <CrButton size="sm" @click="edit(s)">Edit</CrButton>
              <CrButton size="sm" variant="plain" @click="toggle(s)">{{
                s.enabled ? 'Turn off' : 'Turn on'
              }}</CrButton>
              <CrButton size="sm" variant="plain" @click="remove(s)">{{
                confirming === s.id ? 'Click again to remove' : 'Remove'
              }}</CrButton>
            </div>
          </div>
        </CrCard>

        <CrCard title="Recent calls">
          <div v-if="!calls.length" class="cr-card__section cr-text-secondary">No calls yet.</div>
          <div v-else class="cr-table-wrap">
            <table class="cr-table">
              <thead>
                <tr>
                  <th>Tool</th>
                  <th>Status</th>
                  <th>By</th>
                  <th>When</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="c in calls" :key="c.id">
                  <td>
                    <Link route="operations.show" :params="{ id: c.id }">{{ c.tool }}</Link>
                    <div class="cr-text-muted cr-text-sm">{{ c.server }}</div>
                  </td>
                  <td>
                    <CrBadge :tone="tone(c.status)">{{ c.status.replace('_', ' ') }}</CrBadge>
                  </td>
                  <td class="cr-text-sm">{{ c.actor ?? 'Unknown' }}</td>
                  <td class="cr-text-sm">{{ when(c.createdAt) }}</td>
                </tr>
              </tbody>
            </table>
          </div>
        </CrCard>
      </div>

      <CrCard id="mcp-editor" :title="draft.id ? 'Edit MCP server' : 'Connect an MCP server'">
        <form class="cr-card__section cr-stack" @submit.prevent="save">
          <div class="cr-field">
            <label class="cr-field__label" for="mcp-name">Name</label>
            <input
              id="mcp-name"
              v-model="draft.name"
              class="cr-input"
              maxlength="80"
              placeholder="e.g. Sentry"
              required
            />
          </div>
          <div class="cr-field">
            <label class="cr-field__label" for="mcp-url">MCP URL</label>
            <input
              id="mcp-url"
              v-model="draft.url"
              class="cr-input"
              maxlength="500"
              placeholder="https://mcp.example.com/mcp"
              required
            />
            <div class="cr-field__help">Streamable HTTP. Changing it turns every tool off.</div>
          </div>
          <div class="cr-field">
            <label class="cr-field__label" for="mcp-token">Bearer token</label>
            <input
              id="mcp-token"
              v-model="draft.token"
              type="password"
              class="cr-input"
              maxlength="2000"
              autocomplete="off"
              :placeholder="draft.hasToken ? 'Saved. Leave empty to keep it' : 'Optional'"
            />
            <div class="cr-field__help">Stored encrypted and never shown again.</div>
          </div>
          <label v-if="draft.hasToken" class="cr-switch">
            <input v-model="draft.clearToken" type="checkbox" />
            <span>Remove the saved token</span>
          </label>
          <label class="cr-switch">
            <input v-model="draft.enabled" type="checkbox" />
            <span>On</span>
          </label>
          <div class="cr-inline">
            <CrButton
              type="submit"
              variant="primary"
              :disabled="!draft.name.trim() || !draft.url.trim()"
              >{{ draft.id ? 'Save' : 'Connect and list tools' }}</CrButton
            >
            <CrButton v-if="draft.id" variant="plain" @click="reset">Cancel</CrButton>
          </div>
        </form>
      </CrCard>
    </div>
  </AppLayout>
</template>
