<script setup lang="ts">
import { computed, onBeforeUnmount, reactive, ref, watch } from 'vue'
import { Head, router } from '@inertiajs/vue3'
import { Link } from '@adonisjs/inertia/vue'
import { CrBadge, CrBanner, CrButton, CrCard, CrModal } from '@rootadmin/ui'
import { urlFor } from '~/client'
import { type Json, when } from '~/operations'
import { noteLines } from '~/release_notes'
import SettingsLayout from '~/layouts/settings_layout.vue'

type Release = { version: string; publishedAt: string | null; notes: string; url: string }
type State = {
  version: string | null
  busy: boolean
  last: {
    state: 'running' | 'succeeded' | 'failed'
    from: string
    to: string
    message: string
    startedAt: string
  } | null
  error: string | null
}
const props = defineProps<{
  state: State
  channel: 'stable' | 'beta'
  settings: { autoCheck: boolean; updateAgents: boolean }
  blocked: string | null
  checkedAt: string | null
  checkError: string | null
  releases: Release[]
  current: Release | null
  servers: {
    id: string
    name: string
    status: string
    agentVersion: string | null
    behind: boolean
    panelHost: boolean
    agentUpdate: boolean
  }[]
}>()

const latest = computed(() => props.releases[0] ?? null)
const command = computed(() =>
  props.channel === 'beta' ? 'sudo rootadmin-update --channel beta' : 'sudo rootadmin-update'
)
const form = reactive({ channel: props.channel, ...props.settings })
const working = ref('')
const confirming = ref(false)

function run(name: string, input: Record<string, Json> = {}) {
  working.value = name
  router.post(urlFor('settings.updates.store'), { name, input } as never, {
    preserveScroll: true,
    onFinish: () => (working.value = ''),
  })
}
function update() {
  confirming.value = false
  if (latest.value) run('panel.update', { version: latest.value.version })
}

// While updating, the panel goes away and comes back: ask until it settles,
// then load the page again from the version that answers.
const away = ref(false)
let timer: ReturnType<typeof setTimeout> | undefined
async function poll() {
  try {
    const res = await fetch(urlFor('settings.updates.status'), {
      headers: { Accept: 'application/json' },
    })
    if (!res.ok) throw new Error(String(res.status))
    away.value = false
    if (!((await res.json()) as State).busy) return window.location.reload()
  } catch {
    away.value = true
  }
  timer = setTimeout(poll, 2500)
}
watch(
  () => props.state.busy,
  (busy) => {
    clearTimeout(timer)
    if (busy && typeof window !== 'undefined') timer = setTimeout(poll, 2500)
  },
  { immediate: true }
)
onBeforeUnmount(() => clearTimeout(timer))
</script>

<template>
  <Head title="Updates" />
  <SettingsLayout title="Settings" description="Your account, security and access.">
    <CrBanner
      v-if="state.busy"
      tone="info"
      :title="away ? 'RootAdmin is restarting' : 'RootAdmin is updating'"
    >
      This page comes back by itself, usually within a minute or two. Sites and apps keep running.
    </CrBanner>
    <CrBanner
      v-else-if="state.error || state.last?.state === 'failed'"
      tone="critical"
      title="The last update did not go through"
    >
      {{ state.error ?? `Update to ${state.last?.to}: ${state.last?.message}` }}
    </CrBanner>
    <CrBanner
      v-else-if="state.last?.state === 'succeeded' && state.last.to === state.version"
      tone="success"
      :title="`Updated from ${state.last.from} to ${state.last.to}`"
    >
      {{ when(state.last.startedAt) }}
    </CrBanner>

    <CrCard :title="latest ? `RootAdmin ${latest.version} is available` : 'RootAdmin'">
      <template #actions>
        <CrBadge :tone="latest ? 'attention' : checkedAt && !checkError ? 'success' : undefined">{{
          latest ? 'Update available' : checkedAt && !checkError ? 'Up to date' : 'Not checked'
        }}</CrBadge>
      </template>
      <div class="cr-card__section cr-stack">
        <div class="cr-kv">
          <span class="cr-kv__key">Installed</span
          ><span>{{ state.version ?? 'Development build' }}</span>
        </div>
        <div class="cr-kv">
          <span class="cr-kv__key">Last checked</span
          ><span>{{ checkedAt ? when(checkedAt) : 'Never' }}</span>
        </div>
        <div v-if="checkError" class="cr-field__error">Could not check: {{ checkError }}</div>

        <template v-if="latest && blocked">
          <p class="cr-text-secondary" style="margin: 0">
            {{ blocked }} To update on the server itself, run:
          </p>
          <pre class="ra-secret">{{ command }}</pre>
        </template>
        <div class="cr-inline">
          <CrButton
            v-if="latest && !blocked"
            variant="primary"
            :loading="working === 'panel.update' || state.busy"
            @click="confirming = true"
            >Update to {{ latest.version }}</CrButton
          >
          <CrButton
            :loading="working === 'panel.update.check'"
            :disabled="state.busy"
            @click="run('panel.update.check')"
            >Check now</CrButton
          >
        </div>
      </div>
    </CrCard>

    <CrCard v-if="releases.length || current" title="Release notes">
      <div
        v-for="r in releases.length ? releases : [current!]"
        :key="r.version"
        class="cr-card__section cr-stack"
      >
        <div class="cr-inline">
          <strong>{{ r.version }}</strong>
          <CrBadge v-if="r.version.includes('-beta.')">Beta</CrBadge>
          <span v-if="r.publishedAt" class="cr-text-muted">{{ when(r.publishedAt) }}</span>
          <a v-if="r.url" :href="r.url" class="cr-link" target="_blank" rel="noopener noreferrer"
            >On GitHub</a
          >
        </div>
        <div class="ra-notes">
          <p
            v-for="(l, i) in noteLines(r.notes)"
            :key="i"
            :class="[`ra-notes__${l.kind}`, l.kind !== 'heading' && 'cr-text-secondary']"
          >
            {{ l.text }}
          </p>
          <p v-if="!r.notes.trim()" class="cr-text-muted">No notes for this release.</p>
        </div>
      </div>
    </CrCard>

    <CrCard title="Channel and automatic updates">
      <div class="cr-card__section cr-stack">
        <form
          class="cr-stack"
          @submit.prevent="run('panel.channel.set', { channel: form.channel })"
        >
          <div class="cr-field">
            <label class="cr-field__label" for="up-channel">Channel</label>
            <select id="up-channel" v-model="form.channel" class="cr-select">
              <option value="stable">Stable: finished releases only</option>
              <option value="beta">Beta: test releases too</option>
            </select>
            <div class="cr-field__help">
              Agents follow the panel, so this covers every server. Changing it installs nothing and
              never goes back to an older version.
            </div>
          </div>
          <div>
            <CrButton
              type="submit"
              :disabled="form.channel === channel || state.busy"
              :loading="working === 'panel.channel.set'"
              >Change channel</CrButton
            >
          </div>
        </form>
        <form
          class="cr-stack"
          @submit.prevent="
            run('panel.update.set', { autoCheck: form.autoCheck, updateAgents: form.updateAgents })
          "
        >
          <label class="cr-switch">
            <input v-model="form.autoCheck" type="checkbox" />
            <span>Look for new releases twice a day (asks GitHub, sends nothing about you)</span>
          </label>
          <label class="cr-switch">
            <input v-model="form.updateAgents" type="checkbox" />
            <span>Keep server agents on the panel's version</span>
          </label>
          <div>
            <CrButton
              type="submit"
              :disabled="
                form.autoCheck === settings.autoCheck && form.updateAgents === settings.updateAgents
              "
              :loading="working === 'panel.update.set'"
              >Save</CrButton
            >
          </div>
        </form>
      </div>
    </CrCard>

    <CrCard v-if="servers.length" title="Server agents">
      <div class="cr-table-wrap">
        <table class="cr-table">
          <thead>
            <tr>
              <th>Server</th>
              <th>Agent</th>
              <th>Status</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="s in servers" :key="s.id">
              <td>
                <Link route="servers.show" :params="{ id: s.id }" class="cr-link">{{
                  s.name
                }}</Link>
              </td>
              <td>{{ s.agentVersion ?? 'Unknown' }}</td>
              <td>
                <CrBadge v-if="s.status !== 'online'" tone="critical">Offline</CrBadge>
                <CrBadge v-else-if="!s.behind" tone="success">In step</CrBadge>
                <CrBadge v-else-if="s.panelHost || s.agentUpdate" tone="attention">Behind</CrBadge>
                <CrBadge v-else tone="warning">Update by hand once</CrBadge>
              </td>
              <td class="is-num">
                <span v-if="s.panelHost" class="cr-text-muted">Updated with the panel</span>
                <CrButton
                  v-else-if="s.behind && s.agentUpdate && s.status === 'online'"
                  size="sm"
                  :disabled="working !== '' || state.busy"
                  @click="run('server.agent.update', { serverId: s.id })"
                  >Update</CrButton
                >
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </CrCard>

    <CrModal v-model:open="confirming" size="sm" :title="`Update to ${latest?.version}?`">
      <p style="margin: 0">
        The panel is away for about a minute. Sites and apps keep running. The database is copied
        first, and everything goes back to {{ state.version }} if the new version does not start.
      </p>
      <template #footer>
        <CrButton variant="plain" @click="confirming = false">Cancel</CrButton>
        <CrButton variant="primary" @click="update">Update now</CrButton>
      </template>
    </CrModal>
  </SettingsLayout>
</template>
