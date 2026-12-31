<script setup lang="ts">
import { computed, ref } from 'vue'
import { Head } from '@inertiajs/vue3'
import { Link } from '@adonisjs/inertia/vue'
import { CrBadge, CrButton, CrCard, CrEmptyState } from '@rootadmin/ui'
import SettingsLayout from '~/layouts/settings_layout.vue'
import { when } from '~/operations'

const props = defineProps<{
  mcpUrl: string
  connections: {
    id: string
    app: string
    publisher: string
    level: string
    person: string | null
    mine: boolean
    createdAt: string
    lastUsedAt: string | null
  }[]
}>()
const levels: Record<string, string> = {
  read: 'Read only',
  operate: 'Deploy and operate',
  full: 'Everything the role allows',
}
const command = computed(() => `claude mcp add --transport http rootadmin ${props.mcpUrl}`)
const copied = ref('')
async function copy(value: string) {
  await navigator.clipboard.writeText(value)
  copied.value = value
  setTimeout(() => (copied.value = ''), 2000)
}
</script>

<template>
  <Head title="Connected apps" />
  <SettingsLayout title="Settings" description="Your account, security and access.">
    <CrCard title="Connect an AI app">
      <div class="cr-card__section cr-stack">
        <div>
          <div class="cr-text-strong">Claude on the web, desktop and mobile</div>
          <p class="cr-text-secondary" style="margin: 4px 0 8px">
            In Customize, Connectors, add a custom connector with this address, then sign in here.
          </p>
          <pre class="ra-secret">{{ mcpUrl }}</pre>
          <CrButton size="sm" icon="copy" style="margin-top: 8px" @click="copy(mcpUrl)">{{
            copied === mcpUrl ? 'Copied' : 'Copy address'
          }}</CrButton>
        </div>
        <div>
          <div class="cr-text-strong">Claude Code</div>
          <p class="cr-text-secondary" style="margin: 4px 0 8px">
            Run this, then type /mcp in Claude Code and choose rootadmin.
          </p>
          <pre class="ra-secret">{{ command }}</pre>
          <CrButton size="sm" icon="copy" style="margin-top: 8px" @click="copy(command)">{{
            copied === command ? 'Copied' : 'Copy command'
          }}</CrButton>
        </div>
      </div>
    </CrCard>
    <CrCard title="Connected apps">
      <div v-if="connections.length" class="cr-table-wrap">
        <table class="cr-table">
          <thead>
            <tr>
              <th>App</th>
              <th>Person</th>
              <th>May do</th>
              <th>Connected</th>
              <th>Last used</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="c in connections" :key="c.id">
              <td>
                <div class="cr-text-strong">{{ c.app }}</div>
                <div class="cr-text-muted cr-text-sm">{{ c.publisher }}</div>
              </td>
              <td>{{ c.mine ? 'You' : c.person }}</td>
              <td>
                <CrBadge>{{ levels[c.level] ?? c.level }}</CrBadge>
              </td>
              <td>{{ when(c.createdAt) }}</td>
              <td>{{ c.lastUsedAt ? when(c.lastUsedAt) : 'Not yet' }}</td>
              <td class="is-num">
                <Link
                  route="settings.connections.destroy"
                  :params="{ id: c.id }"
                  method="delete"
                  as="button"
                  class="cr-btn cr-btn--sm cr-btn--plain"
                  >Disconnect</Link
                >
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      <div v-else class="cr-card__section">
        <CrEmptyState title="No apps connected" icon="link"
          >Apps you allow to use RootAdmin show up here, and you can disconnect them at any
          time.</CrEmptyState
        >
      </div>
    </CrCard>
  </SettingsLayout>
</template>
