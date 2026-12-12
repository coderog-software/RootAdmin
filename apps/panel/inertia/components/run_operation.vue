<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useForm } from '@inertiajs/vue3'
import { CrButton } from '@rootadmin/ui'
import { urlFor } from '~/client'
import RiskBadge from '~/components/risk_badge.vue'
import type { CatalogEntry } from '~/operations'

const props = defineProps<{
  catalog: CatalogEntry[]
  servers?: { id: string; name: string }[]
  /** Preselect an operation and fixed input values (e.g. the current server). */
  initial?: { name?: string; input?: Record<string, string> }
}>()

const selected = ref(props.initial?.name ?? props.catalog[0]?.name ?? '')
const def = computed(() => props.catalog.find((d) => d.name === selected.value))
const values = ref<Record<string, InputValue>>({})
type InputValue = string | boolean
const form = useForm<{ name: string; input: Record<string, InputValue> }>({ name: '', input: {} })

watch(
  def,
  (d) => {
    values.value = Object.fromEntries(
      (d?.fields ?? []).map((f) => [
        f.name,
        props.initial?.input?.[f.name] ??
          (f.type === 'boolean'
            ? false
            : f.type === 'server'
              ? (props.servers?.[0]?.id ?? '')
              : f.type === 'select' && !f.optional
                ? (f.options?.[0] ?? '')
                : ''),
      ])
    )
  },
  { immediate: true }
)

function submit() {
  form
    .transform(() => ({
      name: selected.value,
      // Empty text fields are left out so optional inputs stay optional.
      input: Object.fromEntries(Object.entries(values.value).filter(([, v]) => v !== '')),
    }))
    .post(urlFor('operations.store'))
}
</script>

<template>
  <form class="ra-form" @submit.prevent="submit">
    <div class="cr-field">
      <label class="cr-field__label" for="op-operation">Operation</label>
      <select id="op-operation" v-model="selected" class="cr-select">
        <option v-for="d in catalog" :key="d.name" :value="d.name">{{ d.title }}</option>
      </select>
    </div>
    <div v-if="def" class="cr-stack">
      <p class="cr-text-secondary" style="margin: 0">
        {{ def.description }}
      </p>
      <span class="cr-inline">
        <RiskBadge :risk="def.risk" />
        <code class="cr-mono">{{ def.name }}</code>
      </span>
    </div>
    <template v-for="f in def?.fields ?? []" :key="f.name">
      <label v-if="f.type === 'boolean'" class="cr-switch">
        <input v-model="values[f.name]" type="checkbox" />
        <span>{{ f.label }}</span>
      </label>
      <div v-else class="cr-field">
        <label class="cr-field__label" :for="`op-${f.name}`">{{ f.label }}</label>
        <select
          v-if="f.type === 'server'"
          :id="`op-${f.name}`"
          v-model="values[f.name]"
          class="cr-select"
        >
          <option v-for="sv in servers ?? []" :key="sv.id" :value="sv.id">{{ sv.name }}</option>
        </select>
        <select
          v-else-if="f.type === 'select'"
          :id="`op-${f.name}`"
          v-model="values[f.name]"
          class="cr-select"
        >
          <option v-for="o in f.options" :key="o" :value="o">{{ o }}</option>
        </select>
        <input
          v-else
          :id="`op-${f.name}`"
          v-model="values[f.name]"
          :type="f.sensitive ? 'password' : 'text'"
          class="cr-input"
          maxlength="500"
          autocomplete="off"
        />
        <div v-if="f.help" class="cr-field__help">{{ f.help }}</div>
      </div>
    </template>
    <div v-if="Object.keys(form.errors).length" class="cr-field__error" role="alert">
      {{ Object.values(form.errors)[0] }}
    </div>
    <div>
      <CrButton type="submit" variant="primary" :loading="form.processing" :disabled="!def">
        Request operation
      </CrButton>
    </div>
  </form>
</template>
