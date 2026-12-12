<script setup lang="ts">
import { Head, usePage, router } from '@inertiajs/vue3'
import { Form, Link } from '@adonisjs/inertia/vue'
import { CrBadge, CrCard } from '@rootadmin/ui'
import SettingsLayout from '~/layouts/settings_layout.vue'
import OneTimeSecret from '~/components/one_time_secret.vue'

const props = defineProps<{
  people: {
    id: number
    fullName: string | null
    email: string
    initials: string
    role: string
    mfaEnabled: boolean
    disabled: boolean
    lastLoginAt: string | null
  }[]
  invites: { id: number; email: string; role: string; expiresAt: string }[]
  assignable: string[]
  roleInfo: Record<string, string>
  canManage: boolean
}>()
const page = usePage()
const me = page.props.user!

const editable = (p: (typeof props.people)[number]) =>
  props.canManage && p.id !== me.id && (p.role !== 'owner' || me.role === 'owner')

function changeRole(id: number, e: Event) {
  router.put(
    `/settings/team/${id}/role`,
    { role: (e.target as HTMLSelectElement).value },
    { preserveScroll: true }
  )
}
</script>

<template>
  <Head title="Team" />
  <SettingsLayout title="Settings" description="Your account, security and access.">
    <OneTimeSecret
      v-if="page.flash.inviteLink"
      title="Send this invite link"
      note="It works once and expires in 7 days. Share it privately."
      :value="page.flash.inviteLink"
    />

    <CrCard title="People">
      <div class="cr-table-wrap">
        <table class="cr-table">
          <thead>
            <tr>
              <th>Name</th>
              <th>Role</th>
              <th>Two-factor</th>
              <th>Status</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="p in people" :key="p.id">
              <td>
                <span class="cr-inline cr-inline--nowrap">
                  <span class="cr-avatar cr-avatar--sm">{{ p.initials }}</span>
                  <span
                    ><span class="cr-text-strong">{{ p.fullName }}</span
                    ><br /><span class="cr-text-secondary cr-text-sm">{{ p.email }}</span></span
                  >
                </span>
              </td>
              <td>
                <select
                  v-if="editable(p)"
                  class="cr-select"
                  :value="p.role"
                  :aria-label="`Role for ${p.email}`"
                  @change="changeRole(p.id, $event)"
                >
                  <option v-for="r in assignable" :key="r" :value="r">{{ r }}</option>
                </select>
                <CrBadge v-else>{{ p.role }}</CrBadge>
              </td>
              <td>
                <CrBadge :tone="p.mfaEnabled ? 'success' : 'attention'">{{
                  p.mfaEnabled ? 'On' : 'Off'
                }}</CrBadge>
              </td>
              <td>
                <CrBadge :tone="p.disabled ? 'critical' : 'success'">{{
                  p.disabled ? 'No access' : 'Active'
                }}</CrBadge>
              </td>
              <td class="is-num">
                <Link
                  v-if="editable(p)"
                  route="settings.team.toggle"
                  :params="{ id: p.id }"
                  method="post"
                  as="button"
                  class="cr-btn cr-btn--sm cr-btn--plain"
                >
                  {{ p.disabled ? 'Restore access' : 'Remove access' }}
                </Link>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </CrCard>

    <CrCard v-if="canManage" title="Invite someone">
      <div class="cr-card__section cr-stack">
        <Form
          v-slot="{ processing, errors }"
          route="settings.team.invite"
          class="ra-form"
          reset-on-success
        >
          <div class="cr-field">
            <label class="cr-field__label" for="invite-email">Email</label>
            <input id="invite-email" name="email" type="email" class="cr-input" required />
            <p v-if="errors.email" class="cr-field__error">{{ errors.email }}</p>
          </div>
          <div class="cr-field">
            <label class="cr-field__label" for="invite-role">Role</label>
            <select id="invite-role" name="role" class="cr-select">
              <option v-for="r in assignable" :key="r" :value="r" :selected="r === 'member'">
                {{ r }}: {{ roleInfo[r] }}
              </option>
            </select>
          </div>
          <div>
            <button type="submit" class="cr-btn cr-btn--primary" :disabled="processing">
              Create invite link
            </button>
          </div>
        </Form>

        <div v-if="invites.length" class="cr-table-wrap">
          <table class="cr-table">
            <thead>
              <tr>
                <th>Pending invite</th>
                <th>Role</th>
                <th>Expires</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="i in invites" :key="i.id">
                <td>{{ i.email }}</td>
                <td>
                  <CrBadge>{{ i.role }}</CrBadge>
                </td>
                <td>{{ new Date(i.expiresAt).toLocaleDateString() }}</td>
                <td class="is-num">
                  <Link
                    route="settings.team.invite.revoke"
                    :params="{ id: i.id }"
                    method="delete"
                    as="button"
                    class="cr-btn cr-btn--sm cr-btn--plain"
                    >Revoke</Link
                  >
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>
    </CrCard>
  </SettingsLayout>
</template>
