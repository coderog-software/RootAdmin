<script setup lang="ts">
import { reactive, computed } from 'vue'
import { Head, router } from '@inertiajs/vue3'
import { Link } from '@adonisjs/inertia/vue'
import { CrBanner, CrBadge, CrButton, CrCard } from '@rootadmin/ui'
import { urlFor } from '~/client'
import SettingsLayout from '~/layouts/settings_layout.vue'

const props = defineProps<{
  config: {
    enabled: boolean
    provider: 'anthropic' | 'openai'
    model: string
    baseUrl: string | null
    hasKey: boolean
    shareLogs: boolean
  }
  operation: { name: string; description: string }
  lastChange: { id: string; at: string; by: string | null } | null
}>()

const form = reactive({
  enabled: props.config.enabled,
  provider: props.config.provider,
  model: props.config.model,
  baseUrl: props.config.baseUrl ?? '',
  apiKey: '',
  clearKey: false,
  shareLogs: props.config.shareLogs,
})

const MODEL_HINT = {
  anthropic: 'claude-opus-5-5',
  openai: 'e.g. gpt-5 or llama3.3',
} as const

const keyNeeded = computed(
  () =>
    form.provider === 'anthropic' &&
    form.enabled &&
    !form.apiKey &&
    (!props.config.hasKey || form.clearKey)
)

function save() {
  router.post(urlFor('operations.store'), {
    name: 'copilot.settings.set',
    input: {
      enabled: form.enabled,
      provider: form.provider,
      model: form.model.trim() || undefined,
      baseUrl: form.baseUrl.trim() || undefined,
      apiKey: form.apiKey.trim() || undefined,
      clearKey: form.clearKey || undefined,
      shareLogs: form.shareLogs,
    },
  })
}
</script>

<template>
  <Head title="AI copilot" />
  <SettingsLayout title="Settings" description="Your account, security and access.">
    <CrCard title="AI copilot">
      <template #actions>
        <CrBadge :tone="config.enabled ? 'success' : undefined">{{
          config.enabled ? 'On' : 'Off'
        }}</CrBadge>
      </template>
      <div class="cr-stack">
        <p class="cr-text-secondary" style="margin: 0">
          The copilot answers questions about your servers, projects and operations, explains
          failures, and proposes changes. It never changes anything itself: each change is shown to
          you with a preview and runs only when you approve it, as you.
        </p>

        <CrBanner tone="info" title="What is sent to the provider">
          Your messages, the page you are on, and what the copilot looks up (names, statuses,
          metrics and, if allowed below, logs) go to the model provider you choose. Secrets such as
          passwords, keys and environment variable values are never sent; tokens in logs are masked.
        </CrBanner>

        <form class="cr-stack" @submit.prevent="save">
          <label class="cr-switch">
            <input v-model="form.enabled" type="checkbox" />
            <span>Turn the copilot on for everyone in this panel</span>
          </label>

          <div class="cr-field">
            <label class="cr-field__label" for="ai-provider">Provider</label>
            <select id="ai-provider" v-model="form.provider" class="cr-select">
              <option value="anthropic">Anthropic (Claude)</option>
              <option value="openai">OpenAI-compatible (OpenAI, OpenRouter, Ollama, vLLM)</option>
            </select>
          </div>

          <div class="cr-field">
            <label class="cr-field__label" for="ai-model">Model</label>
            <input
              id="ai-model"
              v-model="form.model"
              class="cr-input"
              autocomplete="off"
              :placeholder="MODEL_HINT[form.provider]"
            />
          </div>

          <div class="cr-field">
            <label class="cr-field__label" for="ai-base">
              Base URL<span v-if="form.provider === 'anthropic'" class="cr-text-muted">
                (optional, for a gateway)</span
              >
            </label>
            <input
              id="ai-base"
              v-model="form.baseUrl"
              class="cr-input"
              autocomplete="off"
              :placeholder="
                form.provider === 'openai'
                  ? 'http://127.0.0.1:11434/v1'
                  : 'https://api.anthropic.com'
              "
            />
            <div class="cr-field__help">
              HTTPS, or plain HTTP only to this machine or a private network address.
            </div>
          </div>

          <div class="cr-field">
            <label class="cr-field__label" for="ai-key">API key</label>
            <input
              id="ai-key"
              v-model="form.apiKey"
              class="cr-input"
              type="password"
              autocomplete="new-password"
              :placeholder="config.hasKey ? 'Saved. Type a new key to replace it' : 'Paste the key'"
            />
            <div class="cr-field__help">
              Stored encrypted with the panel's APP_KEY and never shown again.
              <template v-if="form.provider === 'openai'"> Leave empty for Ollama.</template>
            </div>
            <label v-if="config.hasKey" class="cr-switch" style="margin-top: 6px">
              <input v-model="form.clearKey" type="checkbox" />
              <span>Remove the saved key</span>
            </label>
          </div>

          <label class="cr-switch">
            <input v-model="form.shareLogs" type="checkbox" />
            <span>Let the copilot read operation, build and deploy logs to explain failures</span>
          </label>

          <CrBanner v-if="keyNeeded" tone="warning" title="An API key is needed">
            Anthropic needs an API key before the copilot can be turned on.
          </CrBanner>

          <div class="cr-inline">
            <CrButton type="submit" variant="primary" :disabled="keyNeeded">Save</CrButton>
            <span v-if="lastChange" class="cr-text-secondary cr-text-sm">
              Last changed by {{ lastChange.by ?? 'someone' }} ·
              <Link route="operations.show" :params="{ id: lastChange.id }">view operation</Link>
            </span>
          </div>
        </form>
      </div>
    </CrCard>
  </SettingsLayout>
</template>
