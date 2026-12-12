<script setup lang="ts">
import { Link } from '@adonisjs/inertia/vue'
import { CrBadge } from '@rootadmin/ui'

defineProps<{
  tokens: {
    id: string
    name: string | null
    scopes: string[]
    lastUsedAt: string | null
    expiresAt: string | null
  }[]
  revokeRoute: 'settings.tokens.destroy' | 'agents.tokens.destroy'
  agentId?: number
}>()
const day = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString() : 'Never')
</script>

<template>
  <div class="cr-table-wrap">
    <table class="cr-table">
      <thead>
        <tr>
          <th>Name</th>
          <th>Scopes</th>
          <th>Last used</th>
          <th>Expires</th>
          <th></th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="t in tokens" :key="t.id">
          <td class="cr-text-strong">{{ t.name }}</td>
          <td>
            <span class="cr-inline"
              ><CrBadge v-for="s in t.scopes" :key="s">{{ s }}</CrBadge></span
            >
          </td>
          <td>{{ day(t.lastUsedAt) }}</td>
          <td>{{ day(t.expiresAt) }}</td>
          <td class="is-num">
            <Link
              :route="revokeRoute"
              :params="agentId ? { id: agentId, tokenId: t.id } : { id: t.id }"
              method="delete"
              as="button"
              class="cr-btn cr-btn--sm cr-btn--plain"
              >Revoke</Link
            >
          </td>
        </tr>
      </tbody>
    </table>
  </div>
</template>
