<script setup lang="ts">
import { computed } from 'vue'
import { usedOf } from '~/customers'

/** Usage against limits as labelled progress bars (M17): a customer's package or a reseller's pool. */
const props = defineProps<{
  rows: { key: string; label: string; used: number; max: number | null }[]
}>()
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)
const view = computed(() =>
  props.rows.map((r) => {
    const share = r.max
      ? Math.min(100, Math.round((r.used / r.max) * 100))
      : r.max === 0 && r.used
        ? 100
        : 0
    return { ...r, share, over: r.max !== null && r.used > r.max }
  })
)
</script>

<template>
  <div v-for="r in view" :key="r.key" class="cr-stack ra-usage-row">
    <div class="cr-inline ra-spread">
      <span>{{ cap(r.label) }}</span>
      <span :class="r.over ? 'ra-text-critical' : 'cr-text-secondary'"
        >{{ usedOf(r.used, r.max) }}{{ r.max === null ? ' (no limit)' : '' }}</span
      >
    </div>
    <div
      v-if="r.max !== null"
      class="cr-progress"
      :class="r.over ? 'ra-progress--over' : 'cr-progress--brand'"
    >
      <div class="cr-progress__bar" :style="{ '--value': `${r.share}%` }"></div>
    </div>
  </div>
</template>
