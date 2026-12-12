<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { usePage } from '@inertiajs/vue3'
import { Link } from '@adonisjs/inertia/vue'
import { CrBadge, CrBanner, CrButton, CrEmptyState, CrIcon, useShell } from '@rootadmin/ui'
import RiskBadge from '~/components/risk_badge.vue'
import { copilotDraft } from '~/composables/copilot'

/**
 * The AI copilot drawer (M13). It reads and proposes; every change is a plan
 * card that runs only when the person approves it. Text is rendered as plain
 * text (never HTML), so model output cannot inject markup.
 */
const props = defineProps<{ title?: string }>()

type Message = {
  id: number
  role: 'user' | 'assistant' | 'tools'
  text: string
  tools: string[]
  failed: number
  plans?: string[]
  at: string
}
type Plan = {
  id: string
  operation: string
  title: string
  risk: string
  summary: string
  changes: { label: string; before: string | null; after: string }[]
  status: 'pending' | 'approved' | 'rejected' | 'expired'
  operationId: string | null
  createdAt: string
}
type Conversation = { id: string; title: string; updatedAt: string | null }

const page = usePage()
const { assistantOpen } = useShell()
const isAdmin = computed(() => ['owner', 'admin'].includes(page.props.user?.role ?? ''))

const loaded = ref(false)
const enabled = ref(false)
const model = ref('')
const conversations = ref<Conversation[]>([])
const conversationId = ref<string | null>(null)
const messages = ref<Message[]>([])
const plans = ref<Plan[]>([])
const showHistory = ref(false)
const text = ref('')
const busy = ref(false)
const deciding = ref<string | null>(null)
const error = ref('')
const body = ref<HTMLElement | null>(null)
const input = ref<HTMLTextAreaElement | null>(null)

const TOOL_LABELS: Record<string, string> = {
  list_servers: 'servers',
  get_server_metrics: 'server metrics',
  list_projects: 'projects',
  get_project: 'a project',
  list_databases: 'databases',
  list_operations: 'operations',
  get_operation: 'an operation',
  list_alerts: 'alerts',
  list_actions: 'available actions',
  describe_action: 'an action',
  propose_change: 'a change to propose',
}

function xsrf() {
  const m = document.cookie.match(/(?:^|;\s*)XSRF-TOKEN=([^;]+)/)
  return m ? decodeURIComponent(m[1]) : ''
}

async function api<T>(method: string, url: string, payload?: unknown): Promise<T> {
  const res = await fetch(url, {
    method,
    credentials: 'same-origin',
    headers: {
      'Accept': 'application/json',
      'X-Requested-With': 'XMLHttpRequest',
      ...(payload === undefined ? {} : { 'Content-Type': 'application/json' }),
      ...(method === 'GET' ? {} : { 'X-XSRF-TOKEN': xsrf() }),
    },
    body: payload === undefined ? undefined : JSON.stringify(payload),
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(data.error ?? data.message ?? `Request failed (${res.status})`)
  return data as T
}

async function loadState() {
  try {
    const s = await api<{
      enabled: boolean
      model: string
      conversations: Conversation[]
    }>('GET', '/copilot/state')
    enabled.value = s.enabled
    model.value = s.model
    conversations.value = s.conversations
  } catch (e) {
    error.value = (e as Error).message
  } finally {
    loaded.value = true
  }
}

async function open(id: string) {
  error.value = ''
  showHistory.value = false
  try {
    const c = await api<{ id: string; messages: Message[]; plans: Plan[] }>(
      'GET',
      `/copilot/conversations/${id}`
    )
    conversationId.value = c.id
    messages.value = c.messages
    plans.value = c.plans
    scrollDown()
  } catch (e) {
    error.value = (e as Error).message
  }
}

function newChat() {
  conversationId.value = null
  messages.value = []
  plans.value = []
  error.value = ''
  showHistory.value = false
  nextTick(() => input.value?.focus())
}

async function remove(id: string) {
  try {
    await api('DELETE', `/copilot/conversations/${id}`)
    conversations.value = conversations.value.filter((c) => c.id !== id)
    if (conversationId.value === id) newChat()
  } catch (e) {
    error.value = (e as Error).message
  }
}

function scrollDown() {
  nextTick(() => body.value?.scrollTo({ top: body.value.scrollHeight }))
}

async function send() {
  const t = text.value.trim()
  if (!t || busy.value) return
  error.value = ''
  busy.value = true
  text.value = ''
  const pending: Message = {
    id: -Date.now(),
    role: 'user',
    text: t,
    tools: [],
    failed: 0,
    at: new Date().toISOString(),
  }
  messages.value.push(pending)
  scrollDown()
  try {
    const res = await api<{
      conversationId: string
      title: string
      messages: Message[]
      plans: Plan[]
    }>('POST', '/copilot/chat', {
      conversationId: conversationId.value,
      text: t,
      page: { label: (props.title ?? 'Page').slice(0, 120), path: location.pathname },
    })
    messages.value = [...messages.value.filter((m) => m.id !== pending.id), ...res.messages]
    plans.value = res.plans
    if (conversationId.value !== res.conversationId) {
      conversationId.value = res.conversationId
      conversations.value = [
        { id: res.conversationId, title: res.title, updatedAt: new Date().toISOString() },
        ...conversations.value.filter((c) => c.id !== res.conversationId),
      ]
    }
  } catch (e) {
    messages.value = messages.value.filter((m) => m.id !== pending.id)
    text.value = t
    error.value = (e as Error).message
  } finally {
    busy.value = false
    scrollDown()
  }
}

async function decide(plan: Plan, approve: boolean) {
  deciding.value = plan.id
  error.value = ''
  try {
    const res = await api<{ operationId?: string; status: string }>(
      'POST',
      `/copilot/plans/${plan.id}/${approve ? 'approve' : 'reject'}`
    )
    plan.status = approve ? 'approved' : 'rejected'
    if (res.operationId) plan.operationId = res.operationId
  } catch (e) {
    error.value = (e as Error).message
  } finally {
    deciding.value = null
  }
}

function onKey(e: KeyboardEvent) {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
    e.preventDefault()
    send()
  }
}

/** Messages, with each plan card after the round that proposed it. */
const timeline = computed(() => {
  type Item = { kind: 'msg'; m: Message } | { kind: 'plan'; p: Plan }
  const byId = new Map(plans.value.map((p) => [p.id, p]))
  const items: Item[] = []
  for (const m of messages.value) {
    items.push({ kind: 'msg', m })
    for (const id of m.plans ?? []) {
      const p = byId.get(id)
      if (p) {
        items.push({ kind: 'plan', p })
        byId.delete(id)
      }
    }
  }
  for (const p of byId.values()) items.push({ kind: 'plan', p })
  return items
})

const paragraphs = (t: string) => t.split(/\n{2,}/).filter((p) => p.trim())
/** **bold** and `code` only, as text nodes: never HTML from the model. */
const segments = (t: string) =>
  t
    .split(/(\*\*[^*\n]+\*\*|`[^`\n]+`)/)
    .filter(Boolean)
    .map((x) =>
      x.startsWith('**') && x.endsWith('**') && x.length > 4
        ? { kind: 'b', text: x.slice(2, -2) }
        : x.startsWith('`') && x.endsWith('`') && x.length > 2
          ? { kind: 'code', text: x.slice(1, -1) }
          : { kind: 't', text: x }
    )
const looked = (tools: string[]) => [...new Set(tools.map((t) => TOOL_LABELS[t] ?? t))].join(', ')

watch(
  assistantOpen,
  async (isOpen) => {
    if (isOpen && !loaded.value) await loadState()
    if (isOpen) nextTick(() => input.value?.focus())
  },
  { immediate: true }
)

watch(
  [copilotDraft, loaded],
  async () => {
    const d = copilotDraft.value
    if (!d || !loaded.value || !enabled.value || busy.value) return
    copilotDraft.value = null
    newChat()
    text.value = d.text
    if (d.send) await send()
  },
  { immediate: true }
)
</script>

<template>
  <div class="cr-assistant__header">
    <span class="cr-assistant__title"
      ><CrIcon name="sparkles" /> Copilot
      <span v-if="enabled && model" class="cr-text-muted cr-text-sm ra-truncate">{{
        model
      }}</span></span
    >
    <template v-if="enabled">
      <button
        class="cr-btn cr-btn--plain cr-btn--icon"
        type="button"
        aria-label="Past conversations"
        :aria-pressed="showHistory"
        @click="showHistory = !showHistory"
      >
        <CrIcon name="clock" />
      </button>
      <button
        class="cr-btn cr-btn--plain cr-btn--icon"
        type="button"
        aria-label="New conversation"
        @click="newChat"
      >
        <CrIcon name="square-pen" />
      </button>
    </template>
  </div>

  <div ref="body" class="cr-assistant__body">
    <div v-if="!loaded" class="cr-ai-working">
      <span class="cr-ai-working__dots"><i /><i /><i /></span> Loading
    </div>

    <CrEmptyState v-else-if="!enabled" title="The AI copilot is off" icon="sparkles" center>
      <template v-if="isAdmin">
        Choose a model provider and turn it on in
        <Link route="settings.ai">Settings › AI copilot</Link>.
      </template>
      <template v-else>Ask an admin to turn it on in Settings.</template>
    </CrEmptyState>

    <template v-else-if="showHistory">
      <p v-if="!conversations.length" class="cr-text-secondary">No conversations yet.</p>
      <div v-for="c in conversations" :key="c.id" class="cr-inline ra-copilot-history">
        <button
          class="cr-btn cr-btn--plain ra-copilot-history__open"
          type="button"
          @click="open(c.id)"
        >
          <span class="ra-truncate">{{ c.title }}</span>
        </button>
        <button
          class="cr-btn cr-btn--plain cr-btn--icon"
          type="button"
          :aria-label="`Delete ${c.title}`"
          @click="remove(c.id)"
        >
          <CrIcon name="trash" />
        </button>
      </div>
    </template>

    <template v-else>
      <CrEmptyState
        v-if="!timeline.length && !busy"
        title="Ask about this panel"
        icon="sparkles"
        center
      >
        For example: why did the last deploy fail? Which server is busiest? Raise the memory limit
        for my API. Changes are always shown to you first.
      </CrEmptyState>

      <template
        v-for="item in timeline"
        :key="item.kind + (item.kind === 'msg' ? item.m.id : item.p.id)"
      >
        <template v-if="item.kind === 'msg'">
          <div
            v-if="item.m.role === 'user'"
            class="cr-ai-msg cr-ai-msg--user ra-copilot-text"
            v-text="item.m.text"
          />
          <div
            v-else-if="item.m.role === 'tools'"
            v-show="item.m.failed"
            class="cr-text-muted cr-text-sm"
          >
            <CrIcon name="alert" /> A lookup failed; the copilot was told why.
          </div>
          <div v-else class="cr-stack ra-copilot-answer">
            <div v-if="item.m.tools.length" class="cr-ai-steps">
              <CrIcon name="search" /> Looked up {{ looked(item.m.tools) }}
            </div>
            <div v-if="item.m.text" class="cr-ai-msg ra-copilot-text">
              <p v-for="(para, i) in paragraphs(item.m.text)" :key="i">
                <template v-for="(seg, j) in segments(para)" :key="j"
                  ><strong v-if="seg.kind === 'b'" v-text="seg.text" /><code
                    v-else-if="seg.kind === 'code'"
                    class="cr-mono"
                    v-text="seg.text" /><span v-else v-text="seg.text"
                /></template>
              </p>
            </div>
          </div>
        </template>

        <div v-else class="cr-card cr-card--subdued ra-copilot-plan">
          <div class="cr-stack">
            <div class="cr-inline">
              <span class="cr-text-strong">{{ item.p.title }}</span>
              <RiskBadge :risk="item.p.risk" />
            </div>
            <p class="ra-copilot-text" style="margin: 0" v-text="item.p.summary" />
            <table v-if="item.p.changes.length" class="cr-table ra-copilot-changes">
              <tbody>
                <tr v-for="c in item.p.changes" :key="c.label">
                  <td class="cr-text-secondary">{{ c.label }}</td>
                  <td>
                    <span v-if="c.before !== null" class="ra-copilot-before">{{ c.before }}</span>
                    <span v-if="c.before !== null"> → </span>
                    <span class="cr-text-strong">{{ c.after }}</span>
                  </td>
                </tr>
              </tbody>
            </table>
            <code class="cr-mono cr-text-sm">{{ item.p.operation }}</code>
            <div v-if="item.p.status === 'pending'" class="cr-inline">
              <CrButton
                variant="primary"
                size="sm"
                :disabled="deciding === item.p.id"
                @click="decide(item.p, true)"
                >Approve and run</CrButton
              >
              <CrButton size="sm" :disabled="deciding === item.p.id" @click="decide(item.p, false)"
                >Reject</CrButton
              >
            </div>
            <div v-else class="cr-inline">
              <CrBadge
                :tone="
                  item.p.status === 'approved'
                    ? 'success'
                    : item.p.status === 'rejected'
                      ? 'critical'
                      : undefined
                "
                >{{ item.p.status }}</CrBadge
              >
              <Link v-if="item.p.operationId" :href="`/operations/${item.p.operationId}`"
                >View operation</Link
              >
            </div>
          </div>
        </div>
      </template>

      <div v-if="busy" class="cr-ai-working">
        <span class="cr-ai-working__dots"><i /><i /><i /></span> Thinking
      </div>
    </template>

    <CrBanner v-if="error" tone="critical">{{ error }}</CrBanner>
  </div>

  <div v-if="enabled && !showHistory" class="cr-assistant__footer">
    <form class="cr-composer" @submit.prevent="send">
      <textarea
        ref="input"
        v-model="text"
        rows="2"
        maxlength="4000"
        aria-label="Message the copilot"
        placeholder="Ask about this page, a failure, or a change"
        @keydown="onKey"
      />
      <div class="cr-composer__bar">
        <span class="cr-text-muted cr-text-sm" style="flex: 1">Changes need your approval</span>
        <button
          class="cr-btn cr-btn--primary cr-btn--icon"
          type="submit"
          aria-label="Send"
          :disabled="busy || !text.trim()"
        >
          <CrIcon name="arrow-up" />
        </button>
      </div>
    </form>
  </div>
</template>
