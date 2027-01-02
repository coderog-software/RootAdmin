<script setup lang="ts">
import { reactive } from 'vue'
import { router, usePage } from '@inertiajs/vue3'
import { CrBadge, CrButton, CrCard } from '@rootadmin/ui'
import { when } from '~/operations'

/**
 * People of a customer or reseller (M17): who can sign in, open invites, and
 * a form to invite someone. The page says where invites and toggles go.
 */
const props = defineProps<{
  title: string
  people: { id: number; email: string; fullName: string | null; disabled: boolean }[]
  invites: { id: number; email: string; expiresAt: string | null }[]
  inviteUrl: string
  toggleUrl: (id: number) => string
  placeholder?: string
  /** The signed-in person, who cannot turn themselves off. */
  selfId?: number | null
}>()

const page = usePage()
const invite = reactive({ email: '' })
const send = () => router.post(props.inviteUrl, { email: invite.email.trim() })
const toggle = (id: number) => router.post(props.toggleUrl(id), {})
</script>

<template>
  <CrCard :title="title">
    <div class="cr-card__section cr-stack">
      <slot />
      <div v-for="u in people" :key="u.id" class="cr-inline ra-spread">
        <span>
          {{ u.fullName ?? u.email }}
          <span class="cr-text-muted"> · {{ u.email }}</span>
          <CrBadge v-if="u.disabled" tone="warning">Turned off</CrBadge>
        </span>
        <CrButton v-if="u.id !== selfId" size="sm" variant="plain" @click="toggle(u.id)">{{
          u.disabled ? 'Turn on' : 'Turn off'
        }}</CrButton>
      </div>
      <div v-for="i in invites" :key="'i' + i.id" class="cr-text-sm cr-text-muted">
        Invited {{ i.email }}, link valid until {{ when(i.expiresAt) }}
      </div>
      <div v-if="page.flash.inviteLink" class="cr-stack">
        <div class="cr-text-sm">Send this link to them. It works once, for 7 days:</div>
        <code class="cr-mono ra-secret">{{ page.flash.inviteLink }}</code>
      </div>
      <form class="cr-inline" @submit.prevent="send">
        <input
          v-model="invite.email"
          type="email"
          class="cr-input"
          :placeholder="placeholder ?? 'name@example.com'"
          aria-label="Email to invite"
          required
        />
        <CrButton type="submit" size="sm">Invite</CrButton>
      </form>
      <p v-if="page.props.errors?.email" class="cr-field__error">
        {{ page.props.errors.email }}
      </p>
    </div>
  </CrCard>
</template>
