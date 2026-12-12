<script setup lang="ts">
import { computed, reactive, ref } from 'vue'
import { Head, router, usePage } from '@inertiajs/vue3'
import { Link } from '@adonisjs/inertia/vue'
import { CrBadge, CrButton, CrCard, CrEmptyState } from '@rootadmin/ui'
import AppLayout from '~/layouts/app_layout.vue'
import LogViewer from '~/components/log_viewer.vue'
import OneTimeSecret from '~/components/one_time_secret.vue'
import { urlFor } from '~/client'
import { type CatalogEntry, when } from '~/operations'
import { type AddonView, addonTone } from '~/addons'
import BackupTable from '~/components/backup_table.vue'
import BackupConfirm from '~/components/backup_confirm.vue'
import { type BackupView, type ScheduleView, type TargetView, SCHEDULES } from '~/backups'

const props = defineProps<{
  addon: AddonView
  links: { projectId: string; projectName: string; prefix: string; variables: string[] }[]
  projects: { id: string; name: string }[]
  catalog: CatalogEntry[]
  backups: BackupView[]
  backupTargets: TargetView[]
  backupSchedules: ScheduleView[]
  canBackUp: boolean
  backupCatalog: CatalogEntry[]
}>()

const page = usePage()
const isAdmin = computed(() => ['owner', 'admin'].includes(page.props.user?.role ?? ''))
const can = (name: string) => props.catalog.some((c) => c.name === name)
const op = (name: string, input: Record<string, unknown> = {}) =>
  router.post(urlFor('operations.store'), { name, input: { addonId: props.addon.id, ...input } })

const unlinked = computed(() =>
  props.projects.filter((p) => !props.links.some((l) => l.projectId === p.id))
)
const link = reactive({ projectId: '', prefix: '' })
function addLink() {
  if (!link.projectId) return
  op('addon.link', {
    projectId: link.projectId,
    ...(link.prefix.trim() ? { prefix: link.prefix.trim() } : {}),
  })
}
const removal = reactive({ deleteData: false })

const connection = computed(() => {
  const c = page.flash.connection
  return c ? Object.entries(c).map(([k, v]) => `${k}=${v}`) : null
})
const canB = (name: string) => props.backupCatalog.some((c) => c.name === name)
const bop = (name: string, input: Record<string, string | number | boolean>) =>
  router.post(urlFor('operations.store'), { name, input })
const backup = reactive({ targetId: '', schedule: SCHEDULES[0].value, keep: '7' })
const chosenTarget = () => backup.targetId || props.backupTargets[0]?.id
const pending = ref<BackupView | null>(null)
const action = ref<'restore' | 'delete'>('restore')
function ask(b: BackupView, a: 'restore' | 'delete') {
  action.value = a
  pending.value = b
}
function confirmed(b: BackupView) {
  pending.value = null
  bop(action.value === 'restore' ? 'backup.restore' : 'backup.delete', { backupId: b.id })
}

const reveal = () => router.post(urlFor('databases.reveal', { id: props.addon.id }))
</script>

<template>
  <Head :title="addon.name" />
  <AppLayout :title="addon.name">
    <div class="cr-page-header">
      <div>
        <div class="cr-page-header__meta">
          <Link route="databases.index" class="cr-link">Databases</Link>
        </div>
        <h1 class="cr-h1">{{ addon.name }}</h1>
        <div class="cr-page-header__meta">
          {{ addon.kindLabel }} {{ addon.version }} on {{ addon.serverName }} · created
          {{ when(addon.createdAt) }}
        </div>
      </div>
      <div class="cr-inline">
        <CrButton v-if="can('addon.restart')" @click="op('addon.restart')">Restart</CrButton>
      </div>
    </div>

    <OneTimeSecret
      v-if="connection"
      class="ra-gap"
      title="Connection variables"
      :value="connection"
      note="Apps on this server can use these. They are not shown again unless you ask."
    />

    <div class="ra-ops-grid">
      <div class="cr-stack">
        <CrCard title="Connection">
          <div class="cr-card__section cr-stack">
            <div class="cr-kv">
              <span class="cr-kv__key">Status</span>
              <span>
                <CrBadge :tone="addonTone(addon.status)" dot>{{ addon.status }}</CrBadge>
                <Link
                  v-if="addon.operationId"
                  route="operations.show"
                  :params="{ id: addon.operationId }"
                  class="cr-link"
                  style="margin-left: 8px"
                  >Last operation</Link
                >
              </span>
            </div>
            <div v-if="addon.lastError" class="cr-text-muted ra-wrap-line">
              {{ addon.lastError }}
            </div>
            <div class="cr-kv">
              <span class="cr-kv__key">Host</span>
              <span class="cr-mono">{{ addon.host }}:{{ addon.port }}</span>
            </div>
            <div v-if="addon.username" class="cr-kv">
              <span class="cr-kv__key">User</span><span class="cr-mono">{{ addon.username }}</span>
            </div>
            <div v-if="addon.database" class="cr-kv">
              <span class="cr-kv__key">{{ addon.kind === 's3' ? 'Bucket' : 'Database' }}</span>
              <span class="cr-mono">{{ addon.database }}</span>
            </div>
            <div class="cr-kv">
              <span class="cr-kv__key">Memory limit</span>
              <span>{{ addon.memoryMb ? `${addon.memoryMb} MB` : 'None' }}</span>
            </div>
            <div class="cr-kv">
              <span class="cr-kv__key">Gives projects</span>
              <span class="cr-mono">{{ addon.variables.join(', ') }}</span>
            </div>
            <p class="cr-text-secondary" style="margin: 0">
              Reachable only from apps on {{ addon.serverName }}, over its private network. Nothing
              is published to the internet.
            </p>
            <div v-if="isAdmin">
              <CrButton size="sm" icon="key" @click="reveal">Show credentials</CrButton>
            </div>
          </div>
        </CrCard>

        <CrCard title="Connected projects">
          <div v-if="links.length" class="cr-table-wrap">
            <table class="cr-table">
              <thead>
                <tr>
                  <th>Project</th>
                  <th>Variables</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="l in links" :key="l.projectId">
                  <td>
                    <Link route="projects.show" :params="{ id: l.projectId }" class="cr-link">{{
                      l.projectName
                    }}</Link>
                  </td>
                  <td class="cr-mono ra-wrap-line">{{ l.variables.join(', ') }}</td>
                  <td class="is-num">
                    <CrButton
                      v-if="can('addon.unlink')"
                      size="sm"
                      variant="plain"
                      @click="op('addon.unlink', { projectId: l.projectId })"
                      >Disconnect</CrButton
                    >
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
          <div v-else class="cr-card__section">
            <CrEmptyState title="Not connected" icon="link">
              Connect a project to add the connection variables to its next deploy.
            </CrEmptyState>
          </div>
        </CrCard>

        <CrCard v-if="canBackUp" title="Backups">
          <div v-if="!backupTargets.length" class="cr-card__section">
            <p class="cr-text-secondary" style="margin: 0">
              Add a backup target on the
              <Link route="backups.index" class="cr-link">Backups</Link> page first.
            </p>
          </div>
          <form
            v-else-if="canB('backup.run')"
            class="cr-card__section cr-stack"
            @submit.prevent="bop('backup.run', { addonId: addon.id, targetId: chosenTarget() })"
          >
            <select v-model="backup.targetId" class="cr-select" aria-label="Backup target">
              <option value="">To {{ backupTargets[0].name }}</option>
              <option v-for="t in backupTargets.slice(1)" :key="t.id" :value="t.id">
                To {{ t.name }}
              </option>
            </select>
            <div class="cr-inline">
              <CrButton type="submit" variant="primary">Back up now</CrButton>
              <template v-if="canB('backup.schedule.set')">
                <select v-model="backup.schedule" class="cr-select" aria-label="How often">
                  <option v-for="o in SCHEDULES" :key="o.value" :value="o.value">
                    {{ o.label }}
                  </option>
                </select>
                <CrButton
                  @click="
                    bop('backup.schedule.set', {
                      addonId: addon.id,
                      targetId: chosenTarget(),
                      schedule: backup.schedule,
                      keep: Number(backup.keep) || 7,
                    })
                  "
                  >Schedule</CrButton
                >
              </template>
            </div>
          </form>
          <div v-if="backupSchedules.length" class="cr-card__section">
            <div v-for="s in backupSchedules" :key="s.id" class="cr-inline">
              <span
                >Scheduled to {{ s.targetName }}: <span class="cr-mono">{{ s.schedule }}</span> UTC,
                keeping {{ s.keep
                }}<template v-if="s.nextRunAt"> · next {{ when(s.nextRunAt) }}</template></span
              >
              <CrButton
                v-if="canB('backup.schedule.remove')"
                size="sm"
                variant="plain"
                @click="bop('backup.schedule.remove', { scheduleId: s.id })"
                >Stop</CrButton
              >
            </div>
          </div>
          <BackupTable
            :backups="backups"
            :can-restore="canB('backup.restore')"
            :can-delete="canB('backup.delete')"
            @restore="ask($event, 'restore')"
            @delete="ask($event, 'delete')"
          />
        </CrCard>
      </div>

      <div class="cr-stack">
        <CrCard v-if="can('addon.link')" title="Connect a project">
          <form class="cr-card__section cr-stack" @submit.prevent="addLink">
            <p v-if="!unlinked.length" class="cr-text-secondary" style="margin: 0">
              Every project on {{ addon.serverName }} is connected.
            </p>
            <template v-else>
              <select v-model="link.projectId" class="cr-select" aria-label="Project">
                <option value="" disabled>Choose a project</option>
                <option v-for="p in unlinked" :key="p.id" :value="p.id">{{ p.name }}</option>
              </select>
              <input
                v-model="link.prefix"
                class="cr-input cr-mono"
                placeholder="Prefix (optional), e.g. CACHE"
                aria-label="Variable prefix"
                autocomplete="off"
              />
              <p class="cr-text-muted" style="margin: 0">
                Takes effect on the project's next deploy. A project's own variable with the same
                name wins.
              </p>
              <div><CrButton type="submit" :disabled="!link.projectId">Connect</CrButton></div>
            </template>
          </form>
        </CrCard>

        <CrCard v-if="can('addon.restart')" title="Logs">
          <div class="cr-card__section">
            <LogViewer :id="addon.id" kind="addon" />
          </div>
        </CrCard>

        <CrCard v-if="can('addon.delete')" title="Delete">
          <form
            class="cr-card__section cr-stack"
            @submit.prevent="op('addon.delete', { deleteData: removal.deleteData })"
          >
            <p class="cr-text-secondary" style="margin: 0">
              Stops the add-on. Disconnect every project first.
            </p>
            <label class="cr-check">
              <input v-model="removal.deleteData" type="checkbox" />
              <span>Also delete all data (cannot be undone)</span>
            </label>
            <div><CrButton type="submit" variant="critical">Delete add-on</CrButton></div>
          </form>
        </CrCard>
      </div>
    </div>
    <BackupConfirm
      :backup="pending"
      :action="action"
      @confirm="confirmed"
      @cancel="pending = null"
    />
  </AppLayout>
</template>
