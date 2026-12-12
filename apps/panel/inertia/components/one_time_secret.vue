<script setup lang="ts">
import { ref } from 'vue'
import { CrBanner, CrButton } from '@rootadmin/ui'

/** Shows a secret once (new token, invite link, recovery codes) with a copy button. */
const props = defineProps<{ title: string; value: string | string[]; note?: string }>()
const copied = ref(false)
const text = () => (Array.isArray(props.value) ? props.value.join('\n') : props.value)

async function copy() {
  await navigator.clipboard.writeText(text())
  copied.value = true
  setTimeout(() => (copied.value = false), 2000)
}
</script>

<template>
  <CrBanner tone="warning" :title="title">
    <p v-if="note" style="margin: 0 0 8px">{{ note }}</p>
    <pre class="ra-secret">{{ text() }}</pre>
    <template #actions>
      <CrButton size="sm" icon="copy" @click="copy">{{ copied ? 'Copied' : 'Copy' }}</CrButton>
    </template>
  </CrBanner>
</template>
