<script setup lang="ts">
import FlashToasts from '~/components/flash_toasts.vue'
</script>

<template>
  <div class="ra-auth">
    <div class="ra-auth__panel">
      <div class="ra-auth__brand">
        <span class="cr-brand"
          ><span class="cr-brand__mark">RA</span><span class="cr-brand__name">RootAdmin</span></span
        >
      </div>
      <div class="cr-card cr-card--raised">
        <div class="cr-card__section"><slot /></div>
      </div>
    </div>
  </div>
  <FlashToasts />
</template>
