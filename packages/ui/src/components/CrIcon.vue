<script setup lang="ts">
import { computed } from 'vue'
import { iconSvg, type AnyIconName } from '../registry.js'

// Icon markup comes only from the static framework map, never from user input.
const props = defineProps<{ name: AnyIconName; size?: 'sm' | 'lg' }>()
const svg = computed(() => iconSvg(props.name))
</script>

<template>
  <span
    :class="['cr-icon', size && `cr-icon--${size}`]"
    aria-hidden="true"
    :data-icon="name"
    v-html="svg"
  />
</template>
