<script setup lang="ts">
import { computed, watchEffect } from 'vue'
import { usePage } from '@inertiajs/vue3'
import { brandName } from '~/brand'

/**
 * The panel's name and mark, white-labelled (M17 part 3): the provider's
 * brand, or the signed-in person's reseller's. A page may pass its own
 * (the invite page shows the inviting reseller's). Also sets the brand
 * colour for the framework's brand tokens.
 */
type Brand = { name: string; mark: string; color: string | null; logoUrl: string | null }
const props = defineProps<{ brand?: Brand | null }>()
const page = usePage()
const brand = computed<Brand>(
  () =>
    props.brand ??
    (page.props.brand as Brand | undefined) ?? {
      name: 'RootAdmin',
      mark: 'RA',
      color: null,
      logoUrl: null,
    }
)

const COLOR = /^#[0-9a-fA-F]{6}$/
watchEffect(() => {
  if (typeof document === 'undefined') return
  const root = document.documentElement.style
  const color = brand.value.color
  if (color && COLOR.test(color)) {
    root.setProperty('--cr-brand', color)
    root.setProperty('--cr-brand-strong', `color-mix(in srgb, ${color} 85%, black)`)
    root.setProperty('--cr-brand-text', `color-mix(in srgb, ${color} 80%, var(--cr-text, black))`)
  } else {
    for (const v of ['--cr-brand', '--cr-brand-strong', '--cr-brand-text']) root.removeProperty(v)
  }
  brandName.value = brand.value.name
})
</script>

<template>
  <span class="cr-brand">
    <img v-if="brand.logoUrl" :src="brand.logoUrl" alt="" class="ra-brand-logo" />
    <span
      v-else
      class="cr-brand__mark"
      :style="brand.color && COLOR.test(brand.color) ? { background: brand.color } : undefined"
      >{{ brand.mark }}</span
    >
    <span class="cr-brand__name">{{ brand.name }}</span>
  </span>
</template>
