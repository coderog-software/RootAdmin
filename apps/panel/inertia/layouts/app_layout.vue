<script setup lang="ts">
import { computed, ref } from 'vue'
import { router, usePage } from '@inertiajs/vue3'
import { Link } from '@adonisjs/inertia/vue'
import {
  CrAppShell,
  CrBanner,
  CrButton,
  CrCommandPalette,
  CrIcon,
  CrNavItem,
  useTheme,
  type AnyIconName,
  type Command,
} from '@rootadmin/ui'
import FlashToasts from '~/components/flash_toasts.vue'
import CopilotDrawer from '~/components/copilot_drawer.vue'
import BrandMark from '~/components/brand_mark.vue'

defineProps<{ title?: string }>()

const page = usePage()
const { toggleTheme } = useTheme()

const nav = [
  { route: 'overview', href: '/overview', label: 'Overview', icon: 'home' },
  { route: 'projects.index', href: '/projects', label: 'Projects', icon: 'folder' },
  { route: 'catalogue.index', href: '/catalogue', label: 'Catalogue', icon: 'store' },
  { route: 'imports.index', href: '/imports', label: 'Import', icon: 'download' },
  { route: 'deployments.index', href: '/deployments', label: 'Deployments', icon: 'rocket' },
  { route: 'servers.index', href: '/servers', label: 'Servers', icon: 'server' },
  { route: 'domains.index', href: '/domains', label: 'Domains', icon: 'globe' },
  { route: 'databases.index', href: '/databases', label: 'Databases', icon: 'database' },
  { route: 'backups.index', href: '/backups', label: 'Backups', icon: 'archive' },
  { route: 'secrets.index', href: '/secrets', label: 'Secrets', icon: 'key' },
  { route: 'monitoring.index', href: '/monitoring', label: 'Monitoring', icon: 'chart' },
  { route: 'operations.index', href: '/operations', label: 'Operations', icon: 'activity' },
] as const satisfies readonly { route: string; href: string; label: string; icon: AnyIconName }[]

const isAdmin = computed(() => ['owner', 'admin'].includes(page.props.user?.role ?? ''))
// A hosting customer's person (M17) sees only the portal, a reseller's person only its area.
const isCustomer = computed(() => Boolean(page.props.user?.customerId))
const isReseller = computed(() => Boolean(page.props.user?.resellerId))
const isTenant = computed(() => isCustomer.value || isReseller.value)
const portalNav = [
  { route: 'portal.index', href: '/portal', label: 'Projects', icon: 'folder' as const },
]
const resellerNav = [
  { route: 'reseller.index', href: '/reseller', label: 'Customers', icon: 'users' as const },
  {
    route: 'reseller.account',
    href: '/reseller/account',
    label: 'Team and brand',
    icon: 'store' as const,
  },
]
const navItems = computed(() =>
  isCustomer.value
    ? portalNav
    : isReseller.value
      ? resellerNav
      : isAdmin.value
        ? [
            ...nav,
            {
              route: 'approvals.index',
              href: '/approvals',
              label: 'Approvals',
              icon: 'inbox' as const,
            },
            {
              route: 'security.index',
              href: '/security',
              label: 'Security',
              icon: 'lock' as const,
            },
            {
              route: 'email.index',
              href: '/email',
              label: 'Email',
              icon: 'mail' as const,
            },
            {
              route: 'connections.index',
              href: '/connections',
              label: 'Connections',
              icon: 'link' as const,
            },
            {
              route: 'customers.index',
              href: '/customers',
              label: 'Customers',
              icon: 'users' as const,
            },
            {
              route: 'resellers.index',
              href: '/resellers',
              label: 'Resellers',
              icon: 'store' as const,
            },
            {
              route: 'runbooks.index',
              href: '/runbooks',
              label: 'Runbooks',
              icon: 'list' as const,
            },
            {
              route: 'mcp_servers.index',
              href: '/mcp-tools',
              label: 'MCP tools',
              icon: 'puzzle' as const,
            },
            {
              route: 'plugins.index',
              href: '/plugins',
              label: 'Plugins',
              icon: 'layers' as const,
            },
            { route: 'audit.index', href: '/audit', label: 'Audit trail', icon: 'shield' as const },
            { route: 'agents.index', href: '/agents', label: 'AI agents', icon: 'bot' as const },
          ]
        : nav
)

const isActive = (href: string) =>
  page.url === href || page.url.startsWith(`${href}/`) || page.url.startsWith(`${href}?`)

const commands = computed<Command[]>(() => [
  ...navItems.value.map((n) => ({
    id: n.href,
    label: n.label,
    icon: n.icon,
    group: 'Go to',
    run: () => router.visit(n.href),
  })),
  {
    id: 'settings',
    label: 'Settings',
    icon: 'settings',
    group: 'Go to',
    run: () => router.visit('/settings'),
  },
  { id: 'theme', label: 'Toggle dark mode', icon: 'moon', group: 'Actions', run: toggleTheme },
  {
    id: 'logout',
    label: 'Log out',
    icon: 'log-out',
    group: 'Actions',
    run: () => router.post('/logout'),
  },
])

const user = computed(() => page.props.user)

// "Later" hides the notice for that version in this browser.
const LATER = 'ra_update_later'
const later = ref(typeof localStorage === 'undefined' ? null : localStorage.getItem(LATER))
const update = computed(() =>
  page.props.update && page.props.update !== later.value && !isActive('/settings/updates')
    ? page.props.update
    : null
)
function hideUpdate() {
  later.value = page.props.update ?? null
  if (later.value) localStorage.setItem(LATER, later.value)
}
</script>

<template>
  <CrAppShell brand="RootAdmin" brand-mark="RA" :title="title">
    <template #brand><BrandMark /></template>
    <template #nav>
      <CrNavItem
        v-for="n in navItems"
        :key="n.href"
        :as="Link"
        :route="n.route"
        :label="n.label"
        :icon="n.icon"
        :active="isActive(n.href)"
        :count="n.href === '/approvals' ? (page.props.approvals ?? undefined) : undefined"
      />
    </template>

    <template #sidebar-foot>
      <CrNavItem
        :as="Link"
        route="settings.profile"
        label="Settings"
        icon="settings"
        :active="isActive('/settings')"
      />
      <div class="cr-store">
        <span class="cr-store__avatar">{{ user?.initials }}</span>
        <span class="cr-store__name">{{ user?.fullName ?? user?.email }}</span>
        <Link
          route="session.destroy"
          method="post"
          as="button"
          class="cr-shell-btn"
          aria-label="Log out"
          ><CrIcon name="log-out"
        /></Link>
      </div>
    </template>

    <template #breadcrumb>
      <span class="cr-breadcrumb__current">{{ title }}</span>
    </template>

    <CrBanner
      v-if="page.props.maintenance?.enabled"
      tone="warning"
      title="Maintenance mode is on"
      style="margin-bottom: 16px"
    >
      {{
        page.props.maintenance.message ?? 'Changes may be paused while maintenance is in progress.'
      }}
    </CrBanner>

    <CrBanner
      v-if="update"
      tone="info"
      :title="`RootAdmin ${update} is available`"
      style="margin-bottom: 16px"
    >
      See what is new and update when it suits you. Sites and apps keep running.
      <template #actions>
        <Link route="settings.updates" class="cr-btn cr-btn--sm">See the update</Link>
        <CrButton size="sm" variant="plain" @click="hideUpdate">Later</CrButton>
      </template>
    </CrBanner>
    <slot />

    <template v-if="!isTenant" #assistant>
      <CopilotDrawer :title="title" />
    </template>
  </CrAppShell>

  <CrCommandPalette :commands="commands" />
  <FlashToasts />
</template>
