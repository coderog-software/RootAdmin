<script setup lang="ts">
import { Head, usePage } from '@inertiajs/vue3'
import { CrCard, CrEmptyState } from '@rootadmin/ui'
import SettingsLayout from '~/layouts/settings_layout.vue'
import OneTimeSecret from '~/components/one_time_secret.vue'
import TokenForm from '~/components/token_form.vue'
import TokenTable from '~/components/token_table.vue'

defineProps<{
  tokens: {
    id: string
    name: string | null
    scopes: string[]
    createdAt: string
    lastUsedAt: string | null
    expiresAt: string | null
  }[]
  grantable: string[]
  scopes: Record<string, string>
}>()
const page = usePage()
</script>

<template>
  <Head title="API tokens" />
  <SettingsLayout title="Settings" description="Your account, security and access.">
    <OneTimeSecret
      v-if="page.flash.newToken"
      title="Copy your new token"
      note="Send it as a header: Authorization: Bearer <token>. It will not be shown again."
      :value="page.flash.newToken"
    />
    <CrCard title="Your API tokens">
      <TokenTable v-if="tokens.length" :tokens="tokens" revoke-route="settings.tokens.destroy" />
      <div v-else class="cr-card__section">
        <CrEmptyState title="No tokens yet" icon="key"
          >Tokens let scripts and CI call the RootAdmin API as you, limited to the scopes you
          pick.</CrEmptyState
        >
      </div>
    </CrCard>
    <CrCard title="New token">
      <div class="cr-card__section">
        <TokenForm route="settings.tokens.store" :grantable="grantable" :scopes="scopes" />
      </div>
    </CrCard>
  </SettingsLayout>
</template>
