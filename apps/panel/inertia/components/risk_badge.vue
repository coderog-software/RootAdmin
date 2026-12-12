<script setup lang="ts">
import { CrBadge } from '@rootadmin/ui'

defineProps<{ risk: string }>()
const tones = { low: undefined, medium: 'info', high: 'warning', critical: 'critical' } as const
</script>

<template>
  <CrBadge :tone="tones[risk as keyof typeof tones]">{{ risk }} risk</CrBadge>
</template>
