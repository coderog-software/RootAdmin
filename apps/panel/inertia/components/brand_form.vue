<script setup lang="ts">
import { reactive, ref } from 'vue'
import { router } from '@inertiajs/vue3'
import { CrButton } from '@rootadmin/ui'
import { urlFor } from '~/client'
import type { Json } from '~/operations'

/**
 * White-label form (M17 part 3), for the panel's brand or a reseller's. The
 * logo is read in the browser and sent as a data URL; the panel checks its
 * type and size again before keeping it.
 */
export type BrandView = {
  brandName: string | null
  brandColor: string | null
  supportEmail: string | null
  supportUrl: string | null
  logoUrl: string | null
}
const props = defineProps<{
  brand: BrandView
  operation: 'panel.brand.set' | 'reseller.brand.set'
  input?: Record<string, Json>
  namePlaceholder?: string
  disabled?: boolean
}>()

const form = reactive({
  brandName: props.brand.brandName ?? '',
  brandColor: props.brand.brandColor ?? '',
  supportEmail: props.brand.supportEmail ?? '',
  supportUrl: props.brand.supportUrl ?? '',
})
const logo = ref<string | null | undefined>(undefined)
const logoError = ref('')

function pickLogo(event: Event) {
  logoError.value = ''
  const file = (event.target as HTMLInputElement).files?.[0]
  if (!file) return
  if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) {
    logoError.value = 'Use a PNG, JPEG or WebP image.'
    return
  }
  if (file.size > 64 * 1024) {
    logoError.value = 'The logo must be 64 KB or smaller.'
    return
  }
  const reader = new FileReader()
  reader.onload = () => (logo.value = String(reader.result))
  reader.readAsDataURL(file)
}

function save() {
  const input: Record<string, Json> = {
    ...props.input,
    brandName: form.brandName.trim() || null,
    brandColor: form.brandColor.trim() || null,
    supportEmail: form.supportEmail.trim() || null,
    supportUrl: form.supportUrl.trim() || null,
  }
  if (logo.value !== undefined) input.logo = logo.value
  router.post(urlFor('operations.store'), { name: props.operation, input })
}
</script>

<template>
  <form class="cr-card__section cr-stack" @submit.prevent="save">
    <div class="cr-field">
      <label class="cr-field__label" for="brand-name">Name shown</label>
      <input
        id="brand-name"
        v-model="form.brandName"
        class="cr-input"
        maxlength="60"
        :placeholder="namePlaceholder ?? 'RootAdmin'"
      />
    </div>
    <div class="cr-field">
      <label class="cr-field__label" for="brand-color">Colour</label>
      <div class="cr-inline">
        <input
          v-model="form.brandColor"
          type="color"
          class="ra-color-swatch"
          aria-label="Pick a colour"
        />
        <input
          id="brand-color"
          v-model="form.brandColor"
          class="cr-input cr-mono ra-narrow"
          maxlength="7"
          placeholder="#6d5efc"
          pattern="#[0-9a-fA-F]{6}"
        />
        <CrButton v-if="form.brandColor" size="sm" variant="plain" @click="form.brandColor = ''"
          >Default</CrButton
        >
      </div>
    </div>
    <div class="cr-field">
      <label class="cr-field__label" for="brand-logo">Logo</label>
      <div class="cr-inline">
        <img
          v-if="logo || (logo === undefined && brand.logoUrl)"
          :src="logo ?? brand.logoUrl ?? ''"
          alt="Current logo"
          class="ra-brand-logo"
        />
        <input
          id="brand-logo"
          type="file"
          accept="image/png,image/jpeg,image/webp"
          class="cr-input"
          @change="pickLogo"
        />
        <CrButton
          v-if="logo || (logo === undefined && brand.logoUrl)"
          size="sm"
          variant="plain"
          @click="logo = null"
          >Remove</CrButton
        >
      </div>
      <div class="cr-field__help">
        A square PNG, JPEG or WebP, 64 KB at most. SVG is not accepted.
      </div>
      <p v-if="logoError" class="cr-field__error">{{ logoError }}</p>
    </div>
    <div class="cr-field">
      <label class="cr-field__label" for="brand-support-email">Support email</label>
      <input
        id="brand-support-email"
        v-model="form.supportEmail"
        type="email"
        class="cr-input"
        maxlength="254"
      />
    </div>
    <div class="cr-field">
      <label class="cr-field__label" for="brand-support-url">Support page</label>
      <input
        id="brand-support-url"
        v-model="form.supportUrl"
        type="url"
        class="cr-input"
        maxlength="300"
        placeholder="https://"
      />
    </div>
    <div>
      <CrButton type="submit" variant="primary" :disabled="disabled">Save brand</CrButton>
    </div>
  </form>
</template>
