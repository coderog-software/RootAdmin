<script setup lang="ts">
import { Head, usePage } from '@inertiajs/vue3'
import { Form } from '@adonisjs/inertia/vue'
import { CrBadge, CrCard } from '@rootadmin/ui'
import SettingsLayout from '~/layouts/settings_layout.vue'

const page = usePage()
const user = page.props.user!
</script>

<template>
  <Head title="Profile" />
  <SettingsLayout title="Settings" description="Your account, security and access.">
    <CrCard title="Profile">
      <div class="cr-card__section">
        <Form v-slot="{ processing, errors }" route="settings.profile.update" class="ra-form">
          <div class="cr-field">
            <label class="cr-field__label" for="fullName">Full name</label>
            <input
              id="fullName"
              name="fullName"
              class="cr-input"
              :value="user.fullName ?? ''"
              required
            />
            <p v-if="errors.fullName" class="cr-field__error">{{ errors.fullName }}</p>
          </div>
          <div class="cr-field">
            <span class="cr-field__label">Email</span>
            <div>
              {{ user.email }} <CrBadge>{{ user.role }}</CrBadge>
            </div>
          </div>
          <div>
            <button type="submit" class="cr-btn cr-btn--primary" :disabled="processing">
              Save
            </button>
          </div>
        </Form>
      </div>
    </CrCard>

    <CrCard title="Password">
      <div class="cr-card__section">
        <Form
          v-slot="{ processing, errors }"
          route="settings.password"
          class="ra-form"
          reset-on-success
        >
          <div class="cr-field">
            <label class="cr-field__label" for="currentPassword">Current password</label>
            <input
              id="currentPassword"
              name="currentPassword"
              type="password"
              class="cr-input"
              autocomplete="current-password"
              required
            />
            <p v-if="errors.currentPassword" class="cr-field__error">
              {{ errors.currentPassword }}
            </p>
          </div>
          <div class="cr-field">
            <label class="cr-field__label" for="password">New password</label>
            <input
              id="password"
              name="password"
              type="password"
              class="cr-input"
              autocomplete="new-password"
              minlength="12"
              required
            />
            <p v-if="errors.password" class="cr-field__error">{{ errors.password }}</p>
            <p v-else class="cr-field__help">At least 12 characters.</p>
          </div>
          <div class="cr-field">
            <label class="cr-field__label" for="password_confirmation">Confirm new password</label>
            <input
              id="password_confirmation"
              name="password_confirmation"
              type="password"
              class="cr-input"
              autocomplete="new-password"
              required
            />
          </div>
          <div>
            <button type="submit" class="cr-btn" :disabled="processing">Change password</button>
          </div>
        </Form>
      </div>
    </CrCard>
  </SettingsLayout>
</template>
