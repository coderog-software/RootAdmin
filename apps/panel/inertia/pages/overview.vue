<script setup lang="ts">
import { computed } from 'vue'
import { Head, usePage } from '@inertiajs/vue3'
import { CrBanner, CrCard, CrEmptyState, CrStat } from '@rootadmin/ui'
import AppLayout from '~/layouts/app_layout.vue'

const page = usePage()
const firstName = computed(() => page.props.user?.fullName?.split(' ')[0] ?? 'there')
</script>

<template>
  <Head title="Overview" />
  <AppLayout title="Overview">
    <div class="cr-page-header">
      <div>
        <h1 class="cr-h1">Welcome, {{ firstName }}</h1>
        <div class="cr-page-header__meta">Your self-hosted control plane is running.</div>
      </div>
    </div>

    <div class="cr-stack cr-stack--loose">
      <CrBanner tone="magic" title="Foundation is in place">
        Next modules add the server agent, the operation engine and the API and MCP gateway. Press
        Ctrl+K to jump anywhere.
      </CrBanner>

      <div class="cr-grid cr-grid--4">
        <CrStat label="Projects" value="0" />
        <CrStat label="Servers" value="0" />
        <CrStat label="Deployments" value="0" />
        <CrStat label="AI agents" value="0" />
      </div>

      <CrCard>
        <div class="cr-card__section">
          <CrEmptyState title="Connect your first server" icon="server">
            Install the RootAdmin agent on an Ubuntu 24.04 server to start deploying. This arrives
            with module M4.
          </CrEmptyState>
        </div>
      </CrCard>
    </div>
  </AppLayout>
</template>
