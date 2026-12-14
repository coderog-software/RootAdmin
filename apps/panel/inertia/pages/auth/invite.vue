<script setup lang="ts">
import { Head } from '@inertiajs/vue3'
import { Form } from '@adonisjs/inertia/vue'
import AuthLayout from '~/layouts/auth_layout.vue'

defineOptions({ layout: AuthLayout })
defineProps<{ email: string; role: string; token: string }>()
</script>

<template>
  <Head title="Join" />
  <h1 class="cr-h2">
    {{ role === 'customer' || role === 'reseller' ? 'Create your account' : 'Join the team' }}
  </h1>
  <p class="cr-text-secondary" style="margin-bottom: 16px">
    You were invited as <b>{{ role }}</b> with {{ email }}.
  </p>
  <Form v-slot="{ processing, errors }" route="invite.accept" :params="{ token }">
    <div class="ra-auth__form">
      <div class="cr-field">
        <label class="cr-field__label" for="fullName">Full name</label>
        <input id="fullName" name="fullName" class="cr-input" autocomplete="name" required />
        <p v-if="errors.fullName" class="cr-field__error">{{ errors.fullName }}</p>
      </div>
      <div class="cr-field">
        <label class="cr-field__label" for="password">Password</label>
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
        <label class="cr-field__label" for="password_confirmation">Confirm password</label>
        <input
          id="password_confirmation"
          name="password_confirmation"
          type="password"
          class="cr-input"
          autocomplete="new-password"
          required
        />
      </div>
      <button
        type="submit"
        :class="['cr-btn', 'cr-btn--primary', 'cr-btn--block', processing && 'is-loading']"
        :disabled="processing"
      >
        Create my account
      </button>
    </div>
  </Form>
</template>
