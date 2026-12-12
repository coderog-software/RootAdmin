<script setup lang="ts">
defineProps<{
  tone?: 'success' | 'warning' | 'critical' | 'info' | 'attention' | 'brand' | 'magic'
  dot?: boolean
}>()
</script>

<template>
  <span :class="['cr-badge', tone && `cr-badge--${tone}`, dot && 'cr-badge--dot']"><slot /></span>
</template>
