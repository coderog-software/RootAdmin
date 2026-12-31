<script setup lang="ts">
import { computed, ref } from 'vue'
import { Head, router } from '@inertiajs/vue3'
import { CrBanner, CrButton } from '@rootadmin/ui'
import AuthLayout from '~/layouts/auth_layout.vue'
import { urlFor } from '~/client'

defineOptions({ layout: AuthLayout })
type Level = 'read' | 'operate' | 'full'
const props = defineProps<{
  id: string
  app: string
  publisher: string
  returnsTo: string
  local: boolean
  levels: Level[]
  account: string
  role: string
}>()

const text: Record<Level, { title: string; help: string }> = {
  read: { title: 'Read only', help: 'See servers, projects, deployments and logs.' },
  operate: {
    title: 'Deploy and operate',
    help: 'Also deploy, roll back, scale, and change variables, domains and databases.',
  },
  full: {
    title: 'Everything my role allows',
    help: `Also everything else the ${props.role} role can do.`,
  },
}
const level = ref<Level>(props.levels.includes('operate') ? 'operate' : 'read')
const busy = ref(false)
const options = computed(() => props.levels.map((l) => ({ id: l, ...text[l] })))

function decide(decision: 'allow' | 'cancel') {
  busy.value = true
  router.post(
    urlFor('oauth.decide'),
    { id: props.id, decision, level: level.value },
    { onError: () => (busy.value = false) }
  )
}
</script>

<template>
  <Head title="Connect an app" />
  <h1 class="cr-h2">Connect {{ app }}?</h1>
  <p class="cr-text-secondary ra-wrap-line" style="margin-bottom: 16px">
    {{ app }} from <strong>{{ publisher }}</strong> wants to use RootAdmin as
    <strong>{{ account }}</strong>.
  </p>
  <form class="ra-auth__form" @submit.prevent="decide('allow')">
    <fieldset class="ra-levels">
      <legend class="cr-field__label">What it may do</legend>
      <label v-for="o in options" :key="o.id" class="cr-choice">
        <input v-model="level" type="radio" name="level" :value="o.id" />
        <span class="cr-choice__body">
          <span class="cr-choice__title">{{ o.title }}</span>
          <span class="cr-choice__desc ra-levels__help">{{ o.help }}</span>
        </span>
      </label>
    </fieldset>
    <p v-if="level !== 'read'" class="cr-text-secondary cr-text-sm" style="margin: 0">
      High-risk actions always wait for approval in RootAdmin.
    </p>
    <CrBanner v-if="local" tone="warning" title="Did you just start this?">
      This sends you back to an app on your own computer ({{ returnsTo }}). Only allow it if you
      started connecting it yourself.
    </CrBanner>
    <p v-else class="cr-text-secondary cr-text-sm" style="margin: 0">
      You will return to <strong>{{ returnsTo }}</strong>.
    </p>
    <CrButton type="submit" variant="primary" :disabled="busy">Allow</CrButton>
    <CrButton :disabled="busy" @click="decide('cancel')">Cancel</CrButton>
  </form>
</template>
