<script setup lang="ts">
import { computed } from 'vue'
import { CrBadge } from '@rootadmin/ui'

const props = defineProps<{ status: string }>()
const tones = {
  awaiting_approval: 'attention',
  queued: 'info',
  running: 'brand',
  succeeded: 'success',
  failed: 'critical',
  rejected: 'critical',
  cancelled: undefined,
  needs_recovery: 'warning',
} as const
const tone = computed(() => tones[props.status as keyof typeof tones])
const label = computed(() => props.status.replace('_', ' ').replace(/^./, (c) => c.toUpperCase()))
</script>

<template>
  <CrBadge :tone="tone" dot>{{ label }}</CrBadge>
</template>
