<script setup lang="ts">
import CrIcon from './CrIcon.vue'
import type { AnyIconName } from '../registry.js'

withDefaults(
  defineProps<{
    variant?: 'secondary' | 'primary' | 'tertiary' | 'plain' | 'critical' | 'brand' | 'link'
    size?: 'sm' | 'md' | 'lg'
    icon?: AnyIconName
    iconOnly?: boolean
    loading?: boolean
    block?: boolean
    type?: 'button' | 'submit' | 'reset'
  }>(),
  { variant: 'secondary', size: 'md', type: 'button' }
)
</script>

<template>
  <button
    :type="type"
    :class="[
      'cr-btn',
      variant !== 'secondary' && `cr-btn--${variant}`,
      size !== 'md' && `cr-btn--${size}`,
      iconOnly && 'cr-btn--icon',
      block && 'cr-btn--block',
      loading && 'is-loading',
    ]"
    :disabled="loading || undefined"
    :aria-busy="loading || undefined"
  >
    <CrIcon v-if="icon" :name="icon" />
    <slot />
  </button>
</template>
