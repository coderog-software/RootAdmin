<script setup lang="ts">
import { Head } from '@inertiajs/vue3'
import { Form } from '@adonisjs/inertia/vue'
import AuthLayout from '~/layouts/auth_layout.vue'

defineOptions({ layout: AuthLayout })
defineProps<{ token: string; email: string }>()
</script>

<template>
  <Head title="Sign in" />
  <h1 class="cr-h2">Continue to your panel</h1>
  <p class="cr-text-secondary" style="margin-bottom: 16px">
    You are signing in as <strong>{{ email }}</strong>. This link works once.
  </p>
  <Form v-slot="{ processing }" route="login_link.store" :params="{ token }">
    <div class="ra-auth__form">
      <button
        type="submit"
        :class="['cr-btn', 'cr-btn--primary', 'cr-btn--block', processing && 'is-loading']"
        :disabled="processing"
        autofocus
      >
        Continue
      </button>
    </div>
  </Form>
</template>
