<script setup lang="ts">
import CrIcon from './CrIcon.vue'
import type { AnyIconName } from '../registry.js'

const props = defineProps<{
  tone?: 'info' | 'success' | 'warning' | 'critical' | 'magic'
  title?: string
  icon?: AnyIconName
}>()
const fallback: Record<string, AnyIconName> = {
  info: 'info',
  success: 'check-circle',
  warning: 'alert',
  critical: 'x-circle',
  magic: 'sparkles',
}
</script>

<template>
  <div :class="['cr-banner', tone && `cr-banner--${tone}`]" :role="tone === 'critical' ? 'alert' : 'status'">
    <CrIcon class="cr-banner__icon" :name="props.icon ?? fallback[tone ?? 'info']" />
    <div class="cr-banner__body">
      <p v-if="title" class="cr-banner__title">{{ title }}</p>
      <slot />
    </div>
    <div v-if="$slots.actions" class="cr-banner__actions"><slot name="actions" /></div>
  </div>
</template>
