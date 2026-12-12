<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import CrIcon from './CrIcon.vue'
import CrModal from './CrModal.vue'
import { useShell } from '../composables/useShell.js'
import type { AnyIconName } from '../registry.js'

export interface Command {
  id: string
  label: string
  group: string
  icon?: AnyIconName
  keywords?: string
  run: () => void
}

const props = defineProps<{ commands: Command[]; placeholder?: string }>()
const { commandOpen } = useShell()
const query = ref('')
const active = ref(0)
const input = ref<HTMLInputElement>()

const visible = computed(() => {
  const q = query.value.trim().toLowerCase()
  if (!q) return props.commands
  return props.commands.filter((c) => `${c.label} ${c.keywords ?? ''}`.toLowerCase().includes(q))
})
const groups = computed(() => {
  const map = new Map<string, Command[]>()
  for (const c of visible.value) map.set(c.group, [...(map.get(c.group) ?? []), c])
  return [...map.entries()]
})

watch(query, () => (active.value = 0))
watch(commandOpen, async (open) => {
  if (!open) return (query.value = '')
  await nextTick()
  input.value?.focus()
})

function run(c?: Command) {
  if (!c) return
  commandOpen.value = false
  c.run()
}
function onKey(e: KeyboardEvent) {
  const n = visible.value.length
  if (e.key === 'ArrowDown') (e.preventDefault(), (active.value = (active.value + 1) % Math.max(n, 1)))
  if (e.key === 'ArrowUp') (e.preventDefault(), (active.value = (active.value - 1 + n) % Math.max(n, 1)))
  if (e.key === 'Enter') (e.preventDefault(), run(visible.value[active.value]))
}
function onGlobalKey(e: KeyboardEvent) {
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
    e.preventDefault()
    commandOpen.value = !commandOpen.value
  }
}
onMounted(() => document.addEventListener('keydown', onGlobalKey))
onBeforeUnmount(() => document.removeEventListener('keydown', onGlobalKey))
</script>

<template>
  <CrModal v-model:open="commandOpen" class="cr-command" label="Command palette">
    <template #raw>
      <div class="cr-command__search">
        <CrIcon name="search" size="lg" />
        <input
          ref="input"
          v-model="query"
          :placeholder="placeholder ?? 'Search projects, servers, actions…'"
          aria-label="Search commands"
          @keydown="onKey"
        />
        <span class="cr-kbd">esc</span>
      </div>
      <div class="cr-command__list" role="listbox">
        <template v-for="[group, items] in groups" :key="group">
          <div v-if="!query" class="cr-menu__label">{{ group }}</div>
          <button
            v-for="c in items"
            :key="c.id"
            type="button"
            role="option"
            :aria-selected="visible[active]?.id === c.id"
            :class="['cr-menu__item', visible[active]?.id === c.id && 'is-focused']"
            @click="run(c)"
            @mousemove="active = visible.indexOf(c)"
          >
            <CrIcon v-if="c.icon" :name="c.icon" />{{ c.label }}
          </button>
        </template>
        <div v-if="!visible.length" class="cr-command__empty">No results</div>
      </div>
    </template>
  </CrModal>
</template>
