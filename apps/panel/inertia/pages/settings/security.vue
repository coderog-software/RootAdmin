<script setup lang="ts">
import { Head, usePage } from '@inertiajs/vue3'
import { Form } from '@adonisjs/inertia/vue'
import { CrBadge, CrCard } from '@rootadmin/ui'
import SettingsLayout from '~/layouts/settings_layout.vue'
import OneTimeSecret from '~/components/one_time_secret.vue'

defineProps<{
  mfaEnabled: boolean
  recoveryCodesLeft: number
  setup: { secret: string; uri: string } | null
}>()
const page = usePage()
</script>

<template>
  <Head title="Security" />
  <SettingsLayout title="Settings" description="Your account, security and access.">
    <OneTimeSecret
      v-if="page.flash.recoveryCodes"
      title="Save your recovery codes"
      note="Each code works once if you lose your phone. Store them somewhere safe; they will not be shown again."
      :value="page.flash.recoveryCodes"
    />

    <CrCard title="Two-factor sign-in">
      <template #actions>
        <CrBadge :tone="mfaEnabled ? 'success' : 'attention'">{{
          mfaEnabled ? 'On' : 'Off'
        }}</CrBadge>
      </template>
      <div class="cr-card__section cr-stack">
        <template v-if="mfaEnabled">
          <p>
            Sign-in asks for a code from your authenticator app. {{ recoveryCodesLeft }} recovery
            codes left.
          </p>
          <Form v-slot="{ processing, errors }" route="settings.mfa.recovery" class="ra-form">
            <div class="cr-field">
              <label class="cr-field__label" for="code-regen">Current code</label>
              <input
                id="code-regen"
                name="code"
                class="cr-input"
                inputmode="numeric"
                autocomplete="one-time-code"
                required
              />
              <p v-if="errors.code" class="cr-field__error">{{ errors.code }}</p>
            </div>
            <div>
              <button type="submit" class="cr-btn" :disabled="processing">
                New recovery codes
              </button>
            </div>
          </Form>
          <hr class="cr-divider" />
          <Form v-slot="{ processing }" route="settings.mfa.disable" class="ra-form">
            <div class="cr-field">
              <label class="cr-field__label" for="pw-off">Password</label>
              <input
                id="pw-off"
                name="password"
                type="password"
                class="cr-input"
                autocomplete="current-password"
                required
              />
            </div>
            <div class="cr-field">
              <label class="cr-field__label" for="code-off">Current code</label>
              <input
                id="code-off"
                name="code"
                class="cr-input"
                inputmode="numeric"
                autocomplete="one-time-code"
                required
              />
            </div>
            <div>
              <button type="submit" class="cr-btn cr-btn--critical" :disabled="processing">
                Turn off two-factor
              </button>
            </div>
          </Form>
        </template>

        <template v-else-if="setup">
          <p>
            Add this key to your authenticator app (1Password, Google Authenticator, Authy and
            others), then enter the 6-digit code it shows.
          </p>
          <div class="cr-field">
            <span class="cr-field__label">Setup key</span>
            <pre class="ra-secret">{{ setup.secret.match(/.{1,4}/g)?.join(' ') }}</pre>
            <p class="cr-field__help">
              On a phone, <a class="cr-link" :href="setup.uri">open in authenticator app</a>.
            </p>
          </div>
          <Form v-slot="{ processing, errors }" route="settings.mfa.confirm" class="ra-form">
            <div class="cr-field">
              <label class="cr-field__label" for="code">Code from your app</label>
              <input
                id="code"
                name="code"
                class="cr-input"
                inputmode="numeric"
                autocomplete="one-time-code"
                maxlength="7"
                required
              />
              <p v-if="errors.code" class="cr-field__error">{{ errors.code }}</p>
            </div>
            <div>
              <button type="submit" class="cr-btn cr-btn--primary" :disabled="processing">
                Turn on two-factor
              </button>
            </div>
          </Form>
        </template>

        <template v-else>
          <p>
            Protect your account with a code from an authenticator app on top of your password.
            Strongly recommended for owners and admins.
          </p>
          <Form v-slot="{ processing }" route="settings.mfa.start">
            <button type="submit" class="cr-btn cr-btn--primary" :disabled="processing">
              Set up two-factor
            </button>
          </Form>
        </template>
      </div>
    </CrCard>
  </SettingsLayout>
</template>
