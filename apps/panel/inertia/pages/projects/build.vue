<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref } from 'vue'
import { Head, router } from '@inertiajs/vue3'
import { Link } from '@adonisjs/inertia/vue'
import { CrBadge, CrBanner, CrCard } from '@rootadmin/ui'
import AppLayout from '~/layouts/app_layout.vue'
import ExplainButton from '~/components/explain_button.vue'
import { urlFor } from '~/client'
import { when } from '~/operations'
import { type BuildView, type ProjectView, duration, shortSha, toneOf } from '~/builds'

const props = defineProps<{ project: ProjectView; build: BuildView }>()

const log = ref('')
const status = ref(props.build.status)
const box = ref<HTMLElement | null>(null)
let offset = 0
let timer: ReturnType<typeof setTimeout> | null = null
let stopped = false

// Tail the log while the build runs: small JSON polls, no websockets.
async function poll() {
  try {
    const url = urlFor('builds.log', { id: props.build.id }) + `?offset=${offset}`
    const res = await fetch(url, { headers: { Accept: 'application/json' } })
    if (res.ok) {
      const data = (await res.json()) as {
        status: string
        text: string
        offset: number
        done: boolean
      }
      const el = box.value
      const atBottom = !el || el.scrollHeight - el.scrollTop - el.clientHeight < 40
      log.value += data.text
      offset = data.offset
      if (atBottom) nextTick(() => box.value && (box.value.scrollTop = box.value.scrollHeight))
      if (data.status !== status.value) {
        status.value = data.status
        if (data.status !== 'running') router.reload({ only: ['build'] })
      }
      if (data.done) return
    }
  } catch {
    // Keep trying; the network may blip.
  }
  if (!stopped) timer = setTimeout(poll, status.value === 'running' ? 1500 : 300)
}

onMounted(poll)
onBeforeUnmount(() => {
  stopped = true
  if (timer) clearTimeout(timer)
})
</script>

<template>
  <Head :title="`${project.name} #${build.number}`" />
  <AppLayout :title="`${project.name} #${build.number}`">
    <div class="cr-page-header">
      <div>
        <h1 class="cr-h1">
          <Link route="projects.show" :params="{ id: project.id }" class="cr-link">{{
            project.name
          }}</Link>
          · build #{{ build.number }}
        </h1>
        <div class="cr-page-header__meta">
          <CrBadge :tone="toneOf(status)" dot>{{ status }}</CrBadge>
          {{ build.trigger }} · {{ when(build.createdAt) }}
          <template v-if="build.finishedAt"> · took {{ duration(build) }}</template>
        </div>
      </div>
    </div>

    <CrBanner v-if="build.error" tone="critical" title="Build failed" class="ra-gap"
      >{{ build.error }}
      <template #actions>
        <ExplainButton
          :prompt="`Why did build #${build.number} of project ${project.name} fail${build.operationId ? ` (operation ${build.operationId})` : ''}, and how do I fix it?`"
        />
      </template>
    </CrBanner>

    <div class="ra-ops-grid">
      <CrCard title="Log">
        <div class="cr-card__section">
          <pre ref="box" class="ra-log" aria-live="polite">{{
            log || (status === 'running' ? 'Waiting for output…' : 'No output.')
          }}</pre>
        </div>
      </CrCard>
      <CrCard title="Details">
        <div class="cr-card__section">
          <div class="cr-kv">
            <span class="cr-kv__key">Branch</span><span class="cr-mono">{{ build.branch }}</span>
          </div>
          <div class="cr-kv">
            <span class="cr-kv__key">Commit</span
            ><span class="cr-mono">{{ shortSha(build.commitSha) }}</span>
          </div>
          <div v-if="build.commitMessage" class="cr-kv">
            <span class="cr-kv__key">Message</span><span>{{ build.commitMessage }}</span>
          </div>
          <div class="cr-kv">
            <span class="cr-kv__key">Framework</span><span>{{ build.framework ?? '—' }}</span>
          </div>
          <div class="cr-kv">
            <span class="cr-kv__key">Image</span
            ><span class="cr-mono">{{ build.image ?? '—' }}</span>
          </div>
          <div class="cr-kv">
            <span class="cr-kv__key">Server</span><span>{{ project.serverName }}</span>
          </div>
          <div v-if="build.operationId" class="cr-kv">
            <span class="cr-kv__key">Operation</span>
            <Link route="operations.show" :params="{ id: build.operationId }" class="cr-link"
              >View</Link
            >
          </div>
        </div>
      </CrCard>
    </div>
  </AppLayout>
</template>
