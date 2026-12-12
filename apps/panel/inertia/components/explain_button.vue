<script setup lang="ts">
import { CrButton, CrIcon } from '@rootadmin/ui'
import { askCopilot } from '~/composables/copilot'

/** Opens the copilot drawer and asks it to explain a failure. */
const props = defineProps<{ prompt: string }>()
</script>

<template>
  <CrButton size="sm" @click="askCopilot(props.prompt)"
    ><CrIcon name="sparkles" /> Explain this</CrButton
  >
</template>
