<script setup lang="ts">
import CrIcon from './CrIcon.vue'
import type { AnyIconName } from '../registry.js'

/** A sidebar link. Pass `as` (e.g. Inertia's Link) to control navigation. */
defineProps<{ label: string; icon?: AnyIconName; active?: boolean; count?: number; as?: object | string }>()
</script>

<template>
  <component
    :is="as ?? 'a'"
    :class="['cr-nav__item', active && 'is-active']"
    :aria-current="active ? 'page' : undefined"
  >
    <CrIcon v-if="icon" :name="icon" />
    <span class="cr-nav__label">{{ label }}</span>
    <span v-if="count" class="cr-nav__count">{{ count }}</span>
  </component>
</template>
