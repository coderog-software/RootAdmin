<script setup lang="ts">
import { ref } from 'vue'
import { CrButton } from '@rootadmin/ui'
import { urlFor } from '~/client'

/** Last lines a container printed (M11), fetched from its server on demand. */
const props = defineProps<{ kind: 'deployment' | 'addon'; id: string; label?: string }>()

const open = ref(false)
const loading = ref(false)
const text = ref('')
const error = ref('')
const fetchedAt = ref('')

async function load() {
  open.value = true
  loading.value = true
  error.value = ''
  try {
    const res = await fetch(urlFor('logs.show', { kind: props.kind, id: props.id }), {
      headers: { Accept: 'application/json' },
    })
    const body = (await res.json()) as { text?: string; error?: string; fetchedAt?: string }
    if (!res.ok) throw new Error(body.error ?? `HTTP ${res.status}`)
    text.value = body.text || '(no output yet)'
    fetchedAt.value = new Date(body.fetchedAt ?? Date.now()).toLocaleTimeString()
  } catch (e) {
    error.value = (e as Error).message
  } finally {
    loading.value = false
  }
}
</script>

<template>
  <div class="cr-stack">
    <div class="cr-inline">
      <CrButton size="sm" :loading="loading" @click="load">{{
        open ? 'Refresh logs' : (label ?? 'Show logs')
      }}</CrButton>
      <CrButton v-if="open" size="sm" variant="plain" @click="open = false">Hide</CrButton>
      <span v-if="open && fetchedAt && !loading" class="cr-text-muted"
        >Last 500 lines, {{ fetchedAt }}</span
      >
    </div>
    <p v-if="open && error" class="cr-text-muted ra-wrap-line" role="alert">{{ error }}</p>
    <pre v-else-if="open && !loading" class="ra-log ra-log-box">{{ text }}</pre>
  </div>
</template>
