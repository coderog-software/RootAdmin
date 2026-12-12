<script setup lang="ts">
import { ref, watch, onMounted } from 'vue'
import CrIcon from './CrIcon.vue'

const props = defineProps<{ title?: string; size?: 'sm' | 'lg'; label?: string }>()
const open = defineModel<boolean>('open', { default: false })
const dialog = ref<HTMLDialogElement>()

function sync() {
  const d = dialog.value
  if (!d) return
  if (open.value && !d.open) d.showModal()
  if (!open.value && d.open) d.close()
}
watch(open, sync)
onMounted(sync)

// Close when clicking the backdrop (outside the dialog box), like the framework does.
function onClick(e: MouseEvent) {
  const d = dialog.value
  if (!d || e.target !== d) return
  const r = d.getBoundingClientRect()
  if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) open.value = false
}
</script>

<template>
  <dialog
    ref="dialog"
    :class="['cr-modal', props.size && `cr-modal--${props.size}`]"
    :aria-label="props.label ?? props.title"
    @close="open = false"
    @click="onClick"
  >
    <slot name="raw">
      <div v-if="title" class="cr-modal__header">
        <h2 class="cr-modal__title">{{ title }}</h2>
        <button type="button" class="cr-btn cr-btn--plain cr-btn--icon cr-modal__close" aria-label="Close" @click="open = false">
          <CrIcon name="x" />
        </button>
      </div>
      <div class="cr-modal__body"><slot /></div>
      <div v-if="$slots.footer" class="cr-modal__footer"><slot name="footer" /></div>
    </slot>
  </dialog>
</template>
