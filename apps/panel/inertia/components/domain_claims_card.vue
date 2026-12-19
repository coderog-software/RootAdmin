<script setup lang="ts">
import { ref } from 'vue'
import { router } from '@inertiajs/vue3'
import { CrBadge, CrButton, CrCard } from '@rootadmin/ui'
import { urlFor } from '~/client'
import type { Json } from '~/operations'

/**
 * A reseller's domains (M17 part 3). Each one is proved with a DNS TXT
 * record; once verified, the reseller may use it and names under it on its
 * customers' projects.
 */
const props = defineProps<{
  resellerId: string
  claims: {
    id: string
    hostname: string
    verified: boolean
    record: { name: string; value: string }
    lastError: string | null
  }[]
  disabled?: boolean
}>()

const op = (name: string, input: Record<string, Json>) =>
  router.post(urlFor('operations.store'), { name, input })
const hostname = ref('')
const add = () =>
  op('domain.claim', { resellerId: props.resellerId, hostname: hostname.value.trim() })
</script>

<template>
  <CrCard title="Domains">
    <div class="cr-card__section cr-stack">
      <p class="cr-text-sm cr-text-secondary">
        Prove you control a domain by adding a TXT record to its DNS. Once verified, its name and
        every name under it can be used on your customers' projects.
      </p>
      <div v-for="c in claims" :key="c.id" class="cr-stack ra-usage-row">
        <div class="cr-inline ra-spread">
          <span>
            <code class="cr-mono">{{ c.hostname }}</code>
            <CrBadge v-if="c.verified" tone="success">Verified</CrBadge>
            <CrBadge v-else tone="warning">Waiting for DNS</CrBadge>
          </span>
          <span class="cr-inline">
            <CrButton
              v-if="!c.verified"
              size="sm"
              :disabled="disabled"
              @click="op('domain.claim.verify', { claimId: c.id })"
              >Check now</CrButton
            >
            <CrButton
              size="sm"
              variant="plain"
              :disabled="disabled"
              @click="op('domain.claim.remove', { claimId: c.id })"
              >Remove</CrButton
            >
          </span>
        </div>
        <div v-if="!c.verified" class="cr-stack cr-text-sm">
          <span>Add this TXT record to the domain's DNS, then press Check now:</span>
          <span class="cr-text-muted">Name</span>
          <code class="cr-mono ra-secret">{{ c.record.name }}</code>
          <span class="cr-text-muted">Value</span>
          <code class="cr-mono ra-secret">{{ c.record.value }}</code>
          <span v-if="c.lastError" class="cr-text-muted">{{ c.lastError }}</span>
        </div>
      </div>
      <form class="cr-inline" @submit.prevent="add">
        <input
          v-model="hostname"
          class="cr-input cr-mono"
          maxlength="253"
          placeholder="example.com"
          aria-label="Domain to add"
          required
        />
        <CrButton type="submit" size="sm" :disabled="disabled">Add domain</CrButton>
      </form>
    </div>
  </CrCard>
</template>
