<script setup lang="ts">
import { computed } from 'vue'
import { CrBadge } from '@rootadmin/ui'

/** Counts of findings per severity, as badges. Nothing found shows one green badge. */
const props = defineProps<{ counts: Record<string, number> }>()
const order = [
  ['critical', 'critical', 'critical'],
  ['high', 'high', 'warning'],
  ['medium', 'medium', 'info'],
  ['low', 'low', undefined],
  ['unknown', 'unrated', undefined],
] as const
const total = computed(() => Object.values(props.counts).reduce((a, b) => a + b, 0))
</script>

<template>
  <span class="cr-inline ra-vuln-counts">
    <CrBadge v-if="!total" tone="success">No known vulnerabilities</CrBadge>
    <template v-for="[key, label, tone] in order" :key="key">
      <CrBadge v-if="counts[key]" :tone="tone">{{ counts[key] }} {{ label }}</CrBadge>
    </template>
  </span>
</template>
