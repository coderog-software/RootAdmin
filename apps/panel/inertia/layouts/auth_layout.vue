<script setup lang="ts">
import FlashToasts from '~/components/flash_toasts.vue'
import BrandMark from '~/components/brand_mark.vue'
</script>

<template>
  <div class="ra-auth">
    <div class="ra-auth__panel">
      <div class="ra-auth__brand">
        <BrandMark />
      </div>
      <div class="cr-card cr-card--raised">
        <div class="cr-card__section"><slot /></div>
      </div>
    </div>
  </div>
  <FlashToasts />
</template>
