<script setup lang="ts">
import { computed } from 'vue'

/**
 * The last 24 hours of an uptime check as 48 half-hour blocks (M11). Each
 * block says up, partly down or no data in words too, so colour is never
 * the only cue.
 */
const props = defineProps<{ results: { at: string; ok: boolean; latencyMs: number | null }[] }>()

const BLOCKS = 48
const SPAN = 30 * 60_000
const blocks = computed(() => {
  const end = Date.now()
  return Array.from({ length: BLOCKS }, (_, i) => {
    const from = end - (BLOCKS - i) * SPAN
    const inBlock = props.results.filter((r) => {
      const t = new Date(r.at).getTime()
      return t >= from && t < from + SPAN
    })
    const fails = inBlock.filter((r) => !r.ok).length
    const state = !inBlock.length
      ? 'none'
      : fails === 0
        ? 'up'
        : fails === inBlock.length
          ? 'down'
          : 'partial'
    const time = new Date(from).toLocaleTimeString(undefined, {
      hour: '2-digit',
      minute: '2-digit',
    })
    const label = {
      none: `${time}: no data`,
      up: `${time}: up (${inBlock.length} checks)`,
      partial: `${time}: ${fails} of ${inBlock.length} checks failed`,
      down: `${time}: down (${inBlock.length} checks)`,
    }[state]
    return { state, label }
  })
})
</script>

<template>
  <div class="ra-strip" role="list" aria-label="Last 24 hours">
    <span
      v-for="(b, i) in blocks"
      :key="i"
      role="listitem"
      :class="`ra-strip__b is-${b.state}`"
      :title="b.label"
      :aria-label="b.label"
    />
  </div>
</template>
