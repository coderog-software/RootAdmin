<script setup lang="ts">
import { computed } from 'vue'
import { usePage } from '@inertiajs/vue3'
import { Link } from '@adonisjs/inertia/vue'
import AppLayout from '~/layouts/app_layout.vue'

defineProps<{ title: string; description?: string }>()
const page = usePage()
const isAdmin = computed(() => ['owner', 'admin'].includes(page.props.user?.role ?? ''))
const base = [
  { route: 'settings.profile', href: '/settings', label: 'Profile' },
  { route: 'settings.security', href: '/settings/security', label: 'Security' },
  { route: 'settings.tokens', href: '/settings/tokens', label: 'API tokens' },
  { route: 'settings.connections', href: '/settings/connections', label: 'Connected apps' },
  { route: 'settings.team', href: '/settings/team', label: 'Team' },
] as const
const tabs = computed(() =>
  page.props.user?.customerId || page.props.user?.resellerId
    ? base.slice(0, 2) // customers and resellers (M17): their own profile and security only
    : isAdmin.value
      ? [
          ...base,
          { route: 'settings.ai' as const, href: '/settings/ai', label: 'AI copilot' },
          { route: 'settings.sso' as const, href: '/settings/sso', label: 'Single sign-on' },
          { route: 'settings.updates' as const, href: '/settings/updates', label: 'Updates' },
          { route: 'settings.branding' as const, href: '/settings/branding', label: 'Branding' },
        ]
      : base
)
const current = computed(() => page.url.split('?')[0])
</script>

<template>
  <AppLayout title="Settings">
    <div class="cr-page-header">
      <div>
        <h1 class="cr-h1">{{ title }}</h1>
        <div v-if="description" class="cr-page-header__meta">{{ description }}</div>
      </div>
    </div>
    <div class="cr-stack cr-stack--loose">
      <nav class="cr-tabs" role="tablist" aria-label="Settings">
        <Link
          v-for="t in tabs"
          :key="t.route"
          :route="t.route"
          class="cr-tab"
          role="tab"
          :aria-selected="current === t.href"
        >
          {{ t.label }}
        </Link>
      </nav>
      <slot />
    </div>
  </AppLayout>
</template>
