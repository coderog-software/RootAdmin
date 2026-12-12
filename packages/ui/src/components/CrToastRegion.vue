<script setup lang="ts">
import CrIcon from './CrIcon.vue'
import { useToast } from '../composables/useToast.js'

const { toasts, dismiss } = useToast()
</script>

<template>
  <div class="cr-toast-region" role="status" aria-live="polite">
    <div
      v-for="t in toasts"
      :key="t.id"
      :class="['cr-toast', t.tone === 'critical' && 'cr-toast--critical', t.leaving && 'is-leaving']"
    >
      <span>{{ t.message }}</span>
      <button class="cr-btn cr-btn--sm cr-btn--icon" type="button" aria-label="Dismiss" @click="dismiss(t.id)">
        <CrIcon name="x" />
      </button>
    </div>
  </div>
</template>
