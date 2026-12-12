<script setup lang="ts">
defineProps<{ title?: string; variant?: 'flat' | 'raised' | 'subdued' | 'interactive' }>()
</script>

<template>
  <div :class="['cr-card', variant && `cr-card--${variant}`]">
    <div v-if="title || $slots.actions" class="cr-card__header">
      <h2 class="cr-card__title">{{ title }}</h2>
      <div v-if="$slots.actions" class="cr-card__actions"><slot name="actions" /></div>
    </div>
    <slot />
    <div v-if="$slots.footer" class="cr-card__footer"><slot name="footer" /></div>
  </div>
</template>
