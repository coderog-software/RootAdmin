<script setup lang="ts">
defineProps<{ label: string; value: string | number }>()
</script>

<template>
  <div class="cr-card">
    <div class="cr-stat">
      <div class="cr-stat__label"><slot name="label">{{ label }}</slot></div>
      <div class="cr-stat__value">{{ value }}</div>
      <div v-if="$slots.default" class="cr-stat__foot"><slot /></div>
    </div>
  </div>
</template>
