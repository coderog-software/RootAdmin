<script setup lang="ts">
import { Head } from '@inertiajs/vue3'
import { Form } from '@adonisjs/inertia/vue'
import AuthLayout from '~/layouts/auth_layout.vue'

defineOptions({ layout: AuthLayout })
</script>

<template>
  <Head title="Set up RootAdmin" />
  <h1 class="cr-h2">Create the owner account</h1>
  <p class="cr-text-secondary" style="margin-bottom: 16px">
    This page only works once. After the owner exists, new people are invited from Settings.
  </p>

  <Form v-slot="{ processing, errors }" route="setup.store">
    <div class="ra-auth__form">
      <div class="cr-field">
        <label class="cr-field__label" for="fullName">Full name</label>
        <input id="fullName" name="fullName" class="cr-input" autocomplete="name" required />
        <p v-if="errors.fullName" class="cr-field__error">{{ errors.fullName }}</p>
      </div>
      <div class="cr-field">
        <label class="cr-field__label" for="email">Email</label>
        <input
          id="email"
          name="email"
          type="email"
          class="cr-input"
          autocomplete="username"
          required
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
          autocomplete="new-password"
          minlength="12"
          required
        />
        <p v-if="errors.password" class="cr-field__error">{{ errors.password }}</p>
        <p v-else class="cr-field__help">At least 12 characters. A passphrase works well.</p>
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
        Create owner account
      </button>
    </div>
  </Form>
</template>
