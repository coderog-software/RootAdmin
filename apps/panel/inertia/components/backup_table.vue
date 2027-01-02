<script setup lang="ts">
import { Link } from '@adonisjs/inertia/vue'
import { CrBadge, CrButton, CrEmptyState } from '@rootadmin/ui'
import { when } from '~/operations'
import { type BackupView, backupTone, bytes } from '~/backups'

/** Backup history with restore and delete actions (M12). */
defineProps<{
  backups: BackupView[]
  showAddon?: boolean
  canRestore: boolean
  canDelete: boolean
}>()
const emit = defineEmits<{ restore: [b: BackupView]; delete: [b: BackupView] }>()
</script>

<template>
  <div v-if="backups.length" class="cr-table-wrap">
    <table class="cr-table">
      <thead>
        <tr>
          <th>Taken</th>
          <th v-if="showAddon">Backup of</th>
          <th v-else>Target</th>
          <th>Status</th>
          <th class="is-num">Size</th>
          <th />
        </tr>
      </thead>
      <tbody>
        <tr v-for="b in backups" :key="b.id">
          <td>
            {{ when(b.createdAt) }}
            <div class="cr-text-muted">{{ b.trigger === 'schedule' ? 'Scheduled' : 'Manual' }}</div>
          </td>
          <td v-if="showAddon">
            <Link
              v-if="b.addonId"
              route="databases.show"
              :params="{ id: b.addonId }"
              class="cr-link"
              >{{ b.addonName }}</Link
            >
            <span v-else-if="b.addonKind === 'panel'">{{ b.addonName }}</span>
            <span v-else>{{ b.addonName }} <span class="cr-text-muted">(deleted)</span></span>
            <div class="cr-text-muted">to {{ b.targetName }}</div>
          </td>
          <td v-else>{{ b.targetName }}</td>
          <td>
            <CrBadge :tone="backupTone(b.status)" dot>{{ b.status }}</CrBadge>
            <div v-if="b.error" class="cr-text-muted ra-wrap-line">{{ b.error }}</div>
            <div v-if="b.operationId">
              <Link
                route="operations.show"
                :params="{ id: b.operationId }"
                class="cr-link cr-text-muted"
                >View log</Link
              >
            </div>
          </td>
          <td class="is-num">{{ bytes(b.sizeBytes) }}</td>
          <td class="ra-actions">
            <span class="cr-inline">
              <CrButton
                v-if="canRestore && b.status === 'succeeded' && b.addonId"
                size="sm"
                @click="emit('restore', b)"
                >Restore</CrButton
              >
              <CrButton
                v-if="canDelete && b.status !== 'running'"
                size="sm"
                variant="plain"
                @click="emit('delete', b)"
                >Delete</CrButton
              >
            </span>
          </td>
        </tr>
      </tbody>
    </table>
  </div>
  <CrEmptyState v-else title="No backups yet"
    >Back up now, or add a schedule, and backups show here.</CrEmptyState
  >
</template>
