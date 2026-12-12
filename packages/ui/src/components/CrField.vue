<script setup lang="ts">
import { useId } from 'vue'

defineProps<{ label: string; help?: string; error?: string }>()
const model = defineModel<string>()
const id = useId()
defineOptions({ inheritAttrs: false })
</script>

<template>
  <div class="cr-field">
    <label class="cr-field__label" :for="id">{{ label }}</label>
    <input
      :id="id"
      v-model="model"
      class="cr-input"
      v-bind="$attrs"
      :aria-invalid="error ? 'true' : undefined"
      :aria-describedby="error || help ? `${id}-desc` : undefined"
    />
    <p v-if="error" :id="`${id}-desc`" class="cr-field__error">{{ error }}</p>
    <p v-else-if="help" :id="`${id}-desc`" class="cr-field__help">{{ help }}</p>
  </div>
</template>
