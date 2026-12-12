<script setup lang="ts">
import { Form } from '@adonisjs/inertia/vue'

/** Create-token form shared by personal tokens and AI agent tokens. */
defineProps<{
  route: 'settings.tokens.store' | 'agents.tokens.store'
  params?: Record<string, string | number>
  grantable: string[]
  scopes: Record<string, string>
  submitLabel?: string
}>()
</script>

<template>
  <Form
    v-slot="{ processing, errors }"
    :route="route"
    :params="params"
    class="ra-form"
    reset-on-success
  >
    <div class="cr-field">
      <label class="cr-field__label" :for="`name-${params?.id ?? 'me'}`">Name</label>
      <input
        :id="`name-${params?.id ?? 'me'}`"
        name="name"
        class="cr-input"
        placeholder="e.g. CI pipeline"
        maxlength="60"
        required
      />
      <p v-if="errors.name" class="cr-field__error">{{ errors.name }}</p>
    </div>
    <fieldset class="cr-field" style="border: 0; padding: 0; margin: 0">
      <legend class="cr-field__label">Scopes</legend>
      <div class="ra-scopes">
        <label v-for="s in grantable" :key="s" class="cr-check">
          <input type="checkbox" name="scopes[]" :value="s" />
          <span
            ><code>{{ s }}</code
            ><span class="cr-check__desc">{{ scopes[s] }}</span></span
          >
        </label>
      </div>
      <p v-if="errors.scopes" class="cr-field__error">Pick at least one scope.</p>
    </fieldset>
    <div class="cr-field">
      <label class="cr-field__label" :for="`exp-${params?.id ?? 'me'}`">Expires after</label>
      <select :id="`exp-${params?.id ?? 'me'}`" name="expiresInDays" class="cr-select">
        <option value="7">7 days</option>
        <option value="30" selected>30 days</option>
        <option value="90">90 days</option>
        <option value="365">1 year</option>
      </select>
    </div>
    <div>
      <button type="submit" class="cr-btn cr-btn--primary" :disabled="processing">
        {{ submitLabel ?? 'Create token' }}
      </button>
    </div>
  </Form>
</template>
