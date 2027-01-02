<script setup lang="ts">
import { computed } from 'vue'
import { Head, usePage } from '@inertiajs/vue3'
import { Form } from '@adonisjs/inertia/vue'
import AuthLayout from '~/layouts/auth_layout.vue'

defineOptions({ layout: AuthLayout })
defineProps<{ sso: { label: string; enforce: boolean } | null }>()

const page = usePage()
const ssoError = computed(() => (page.props.errors as Record<string, string> | undefined)?.sso)
</script>

<template>
  <Head title="Sign in" />
  <h1 class="cr-h2">Sign in</h1>
  <p class="cr-text-secondary" style="margin-bottom: 16px">Welcome back to your control plane.</p>

  <div v-if="sso" class="ra-auth__form ra-sso">
    <p v-if="ssoError" class="cr-field__error" role="alert">{{ ssoError }}</p>
    <a href="/login/sso" class="cr-btn cr-btn--primary cr-btn--block"
      >Sign in with {{ sso.label }}</a
    >
    <p v-if="sso.enforce" class="cr-text-muted cr-text-sm" style="margin: 0">
      Passwords are only for owners while single sign-on is required.
    </p>
    <div class="ra-sso__or cr-text-muted cr-text-sm"><span>or with a password</span></div>
  </div>

  <Form v-slot="{ processing, errors }" route="session.store">
    <div class="ra-auth__form">
      <div class="cr-field">
        <label class="cr-field__label" for="email">Email</label>
        <input
          id="email"
          name="email"
          type="email"
          class="cr-input"
          autocomplete="username"
          required
          :aria-invalid="errors.email ? 'true' : undefined"
        />
        <p v-if="errors.email" class="cr-field__error">{{ errors.email }}</p>
      </div>
      <div class="cr-field">
        <label class="cr-field__label" for="password">Password</label>
        <input
          id="password"
          name="password"
          type="password"
          class="cr-input"
          autocomplete="current-password"
          required
          :aria-invalid="errors.password ? 'true' : undefined"
        />
        <p v-if="errors.password" class="cr-field__error">{{ errors.password }}</p>
      </div>
      <button
        type="submit"
        :class="['cr-btn', !sso && 'cr-btn--primary', 'cr-btn--block', processing && 'is-loading']"
        :disabled="processing"
      >
        Sign in
      </button>
    </div>
  </Form>
</template>
