<script setup lang="ts">
import { onBeforeUnmount, onMounted } from 'vue'
import { Head, router } from '@inertiajs/vue3'
import { Link } from '@adonisjs/inertia/vue'
import { CrBadge, CrBanner, CrCard } from '@rootadmin/ui'
import AppLayout from '~/layouts/app_layout.vue'
import { when } from '~/operations'

const props = defineProps<{
  operation: {
    id: string
    name: string
    status: string
    error: string | null
    createdAt: string | null
    finishedAt: string | null
    customerId: string | null
  }
}>()

const done = () => ['succeeded', 'failed', 'cancelled', 'rejected'].includes(props.operation.status)
let timer: ReturnType<typeof setInterval> | undefined
onMounted(() => {
  timer = setInterval(() => {
    if (done()) clearInterval(timer)
    else router.reload({ only: ['operation'] })
  }, 2000)
})
onBeforeUnmount(() => clearInterval(timer))
const tone = (s: string) =>
  s === 'succeeded' ? 'success' : s === 'failed' ? 'critical' : s === 'running' ? 'info' : undefined
</script>

<template>
  <Head title="Request" />
  <AppLayout title="Request">
    <div class="cr-page-header">
      <div>
        <Link
          v-if="operation.customerId"
          route="reseller.customers.show"
          :params="{ id: operation.customerId }"
          class="cr-text-muted cr-text-sm"
          >← Back to the customer</Link
        >
        <Link v-else route="reseller.index" class="cr-text-muted cr-text-sm">← Your customers</Link>
        <h1 class="cr-h1">
          <code class="cr-mono">{{ operation.name }}</code>
          <CrBadge :tone="tone(operation.status)">{{ operation.status }}</CrBadge>
        </h1>
        <div class="cr-page-header__meta">
          Requested {{ when(operation.createdAt) }}
          <template v-if="operation.finishedAt">
            · finished {{ when(operation.finishedAt) }}</template
          >
        </div>
      </div>
    </div>
    <CrBanner v-if="operation.error" tone="critical">{{ operation.error }}</CrBanner>
    <CrCard v-else-if="!done()">
      <div class="cr-card__section cr-text-secondary">Working on it. This page updates itself.</div>
    </CrCard>
  </AppLayout>
</template>
