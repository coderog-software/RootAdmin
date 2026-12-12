<script setup lang="ts">
import { Head } from '@inertiajs/vue3'
import { Form } from '@adonisjs/inertia/vue'
import AuthLayout from '~/layouts/auth_layout.vue'

defineOptions({ layout: AuthLayout })
</script>

<template>
  <Head title="Sign in" />
  <h1 class="cr-h2">Sign in</h1>
  <p class="cr-text-secondary" style="margin-bottom: 16px">Welcome back to your control plane.</p>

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
        :class="['cr-btn', 'cr-btn--primary', 'cr-btn--block', processing && 'is-loading']"
        :disabled="processing"
      >
        Sign in
      </button>
    </div>
  </Form>
</template>
