<script setup lang="ts">
import CrIcon from './CrIcon.vue'
import type { AnyIconName } from '../registry.js'

defineProps<{ title: string; icon?: AnyIconName; center?: boolean }>()
</script>

<template>
  <div :class="['cr-empty', center && 'cr-empty--center']">
    <div v-if="icon" class="cr-empty__icon"><CrIcon :name="icon" size="lg" /></div>
    <div class="cr-empty__body">
      <h3 class="cr-empty__title">{{ title }}</h3>
      <p v-if="$slots.default" class="cr-empty__text"><slot /></p>
      <div v-if="$slots.actions" class="cr-inline"><slot name="actions" /></div>
    </div>
  </div>
</template>
