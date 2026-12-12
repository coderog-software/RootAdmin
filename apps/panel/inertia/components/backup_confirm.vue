<script setup lang="ts">
import { computed } from 'vue'
import { CrButton, CrModal } from '@rootadmin/ui'
import { when } from '~/operations'
import type { BackupView } from '~/backups'

/** Asks before a restore or delete, which cannot be undone (M12). */
const props = defineProps<{ backup: BackupView | null; action: 'restore' | 'delete' }>()
const emit = defineEmits<{ confirm: [b: BackupView]; cancel: [] }>()
const open = computed({
  get: () => props.backup !== null,
  set: (v: boolean) => {
    if (!v) emit('cancel')
  },
})
</script>

<template>
  <CrModal
    v-model:open="open"
    size="sm"
    :title="action === 'restore' ? 'Restore this backup?' : 'Delete this backup?'"
  >
    <p v-if="backup && action === 'restore'" style="margin: 0">
      The data in <strong>{{ backup.addonName }}</strong> is replaced with the backup from
      {{ when(backup.createdAt) }}. Anything written since then is lost.
      <template v-if="backup.addonKind === 'redis' || backup.addonKind === 'valkey'">
        It restarts for a few seconds.</template
      >
    </p>
    <p v-else-if="backup" style="margin: 0">
      The backup file from {{ when(backup.createdAt) }} is deleted from {{ backup.targetName }}. It
      cannot be restored afterwards.
    </p>
    <template #footer>
      <CrButton variant="plain" @click="emit('cancel')">Cancel</CrButton>
      <CrButton
        :variant="action === 'restore' ? 'primary' : 'critical'"
        @click="backup && emit('confirm', backup)"
        >{{ action === 'restore' ? 'Restore' : 'Delete' }}</CrButton
      >
    </template>
  </CrModal>
</template>
