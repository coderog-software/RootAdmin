<script setup lang="ts">
import { Head } from '@inertiajs/vue3'
import { CrBadge, CrCard, CrEmptyState } from '@rootadmin/ui'
import AppLayout from '~/layouts/app_layout.vue'

defineProps<{ section: string; title: string; module: string; description: string }>()
</script>

<template>
  <Head :title="title" />
  <AppLayout :title="title">
    <div class="cr-page-header">
      <div>
        <h1 class="cr-h1">{{ title }}</h1>
        <div class="cr-page-header__meta">{{ description }}</div>
      </div>
    </div>
    <CrCard>
      <div class="cr-card__section">
        <CrEmptyState :title="`${title} is coming`" icon="layers" center>
          This area is built in module <CrBadge tone="info">{{ module }}</CrBadge> of the RootAdmin
          plan.
        </CrEmptyState>
      </div>
    </CrCard>
  </AppLayout>
</template>
