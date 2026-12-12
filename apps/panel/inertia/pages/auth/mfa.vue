<script setup lang="ts">
import { Head } from '@inertiajs/vue3'
import { Form } from '@adonisjs/inertia/vue'
import AuthLayout from '~/layouts/auth_layout.vue'

defineOptions({ layout: AuthLayout })
</script>

<template>
  <Head title="Two-factor check" />
  <h1 class="cr-h2">Enter your code</h1>
  <p class="cr-text-secondary" style="margin-bottom: 16px">
    Open your authenticator app, or use one of your recovery codes.
  </p>
  <Form v-slot="{ processing, errors }" route="mfa.verify">
    <div class="ra-auth__form">
      <div class="cr-field">
        <label class="cr-field__label" for="code">Code</label>
        <input
          id="code"
          name="code"
          class="cr-input"
          inputmode="numeric"
          autocomplete="one-time-code"
          autofocus
          required
        />
        <p v-if="errors.code" class="cr-field__error">{{ errors.code }}</p>
      </div>
      <button
        type="submit"
        :class="['cr-btn', 'cr-btn--primary', 'cr-btn--block', processing && 'is-loading']"
        :disabled="processing"
      >
        Verify
      </button>
    </div>
  </Form>
</template>
