<script setup lang="ts">
import { computed, reactive, ref } from 'vue'
import { Head, router, usePage } from '@inertiajs/vue3'
import { Link } from '@adonisjs/inertia/vue'
import { CrBadge, CrButton, CrCard, CrEmptyState } from '@rootadmin/ui'
import AppLayout from '~/layouts/app_layout.vue'
import OneTimeSecret from '~/components/one_time_secret.vue'
import BackupTable from '~/components/backup_table.vue'
import BackupConfirm from '~/components/backup_confirm.vue'
import { urlFor } from '~/client'
import { type CatalogEntry, when } from '~/operations'
import { type BackupView, type ScheduleView, type TargetView, SCHEDULES } from '~/backups'

const props = defineProps<{
  targets: TargetView[]
  schedules: ScheduleView[]
  backups: BackupView[]
  addons: { id: string; name: string; kind: string }[]
  servers: { id: string; name: string }[]
  catalog: CatalogEntry[]
}>()

const page = usePage()
const isAdmin = computed(() => ['owner', 'admin'].includes(page.props.user?.role ?? ''))
const can = (name: string) => props.catalog.some((c) => c.name === name)
type Input = Record<string, string | number | boolean | undefined>
const op = (name: string, input: Input) => router.post(urlFor('operations.store'), { name, input })

const target = reactive({
  name: '',
  kind: 's3',
  endpoint: '',
  region: '',
  bucket: '',
  prefix: '',
  accessKey: '',
  secretKey: '',
})
function addTarget() {
  const t = target
  op(
    'backup.target.set',
    t.kind === 'local'
      ? { name: t.name.trim(), kind: 'local' }
      : {
          name: t.name.trim(),
          kind: 's3',
          endpoint: t.endpoint.trim(),
          region: t.region.trim() || 'auto',
          bucket: t.bucket.trim(),
          prefix: t.prefix.trim() || undefined,
          accessKey: t.accessKey.trim(),
          secretKey: t.secretKey.trim(),
        }
  )
}
const testFrom = reactive<Record<string, string>>({})
const revealKey = (id: string) => router.post(urlFor('backups.key', { id }))

// The panel's own database sits next to the add-ons in the pickers.
const PANEL = 'panel'
const subjects = computed(() => [
  ...props.addons.map((a) => ({ id: a.id, name: a.name })),
  ...(can('backup.panel.run') ? [{ id: PANEL, name: 'RootAdmin panel' }] : []),
])
const scheduleSubjects = computed(() =>
  subjects.value.filter((x) =>
    x.id === PANEL ? can('backup.panel.schedule.set') : can('backup.schedule.set')
  )
)

const plan = reactive({
  addonId: '',
  targetId: '',
  schedule: SCHEDULES[0].value,
  custom: '',
  keep: '7',
})
const planSubject = computed(() => plan.addonId || scheduleSubjects.value[0]?.id)
function addSchedule() {
  const input = {
    targetId: plan.targetId || props.targets[0]?.id,
    schedule: plan.schedule === 'custom' ? plan.custom.trim() : plan.schedule,
    keep: Number(plan.keep) || 7,
  }
  if (planSubject.value === PANEL) op('backup.panel.schedule.set', input)
  else op('backup.schedule.set', { ...input, addonId: planSubject.value })
}
const now = reactive({ addonId: '', targetId: '' })
const nowSubject = computed(() => now.addonId || subjects.value[0]?.id)
function backUpNow() {
  const targetId = now.targetId || props.targets[0]?.id
  if (nowSubject.value === PANEL) op('backup.panel.run', { targetId })
  else op('backup.run', { addonId: nowSubject.value, targetId })
}
function removeSchedule(s: ScheduleView) {
  if (s.addonId) op('backup.schedule.remove', { scheduleId: s.id })
  else op('backup.panel.schedule.remove', {})
}
const canRemove = (s: ScheduleView) =>
  can(s.addonId ? 'backup.schedule.remove' : 'backup.panel.schedule.remove')

const PANEL_NOTE =
  "Backs up the panel's own database. To restore it you need this target's key (Show key) and the panel's APP_KEY, so keep both somewhere safe outside this server."

const pending = ref<BackupView | null>(null)
const action = ref<'restore' | 'delete'>('restore')
function ask(b: BackupView, a: 'restore' | 'delete') {
  action.value = a
  pending.value = b
}
function confirmed(b: BackupView) {
  pending.value = null
  op(action.value === 'restore' ? 'backup.restore' : 'backup.delete', { backupId: b.id })
}
</script>

<template>
  <Head title="Backups" />
  <AppLayout title="Backups">
    <div class="cr-page-header">
      <div>
        <h1 class="cr-h1">Backups</h1>
        <div class="cr-page-header__meta ra-wrap-line">
          Encrypted backups of databases, storage buckets and the panel itself, to S3-compatible
          storage or the server's disk. Every backup is encrypted before it is stored.
        </div>
      </div>
    </div>

    <OneTimeSecret
      v-if="page.flash.backupKey"
      class="ra-gap"
      title="Backup encryption key"
      :value="page.flash.backupKey"
      note="Keep a copy somewhere safe, outside this server. With it, rootadmin-agent decrypt-backup (or node ace backup:decrypt) can open a backup even if RootAdmin is lost."
    />

    <div class="ra-ops-grid">
      <div class="cr-stack">
        <CrCard title="Recent backups">
          <BackupTable
            :backups="backups"
            show-addon
            :can-restore="can('backup.restore')"
            :can-delete="can('backup.delete')"
            @restore="ask($event, 'restore')"
            @delete="ask($event, 'delete')"
          />
        </CrCard>

        <CrCard title="Schedules">
          <div v-if="schedules.length" class="cr-table-wrap">
            <table class="cr-table">
              <thead>
                <tr>
                  <th>Database</th>
                  <th>Target</th>
                  <th>Schedule (UTC)</th>
                  <th class="is-num">Keep</th>
                  <th>Next run</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                <tr v-for="s in schedules" :key="s.id">
                  <td>
                    <Link
                      v-if="s.addonId"
                      route="databases.show"
                      :params="{ id: s.addonId }"
                      class="cr-link"
                      >{{ s.addonName }}</Link
                    >
                    <span v-else>{{ s.addonName }}</span>
                  </td>
                  <td>{{ s.targetName }}</td>
                  <td class="cr-mono">{{ s.schedule }}</td>
                  <td class="is-num">{{ s.keep }}</td>
                  <td>{{ s.nextRunAt ? when(s.nextRunAt) : '—' }}</td>
                  <td>
                    <CrButton
                      v-if="canRemove(s)"
                      size="sm"
                      variant="plain"
                      @click="removeSchedule(s)"
                      >Remove</CrButton
                    >
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
          <CrEmptyState v-else title="No schedules">Add one to back up automatically.</CrEmptyState>
        </CrCard>
      </div>

      <div class="cr-stack">
        <CrCard title="Targets">
          <div class="cr-card__section cr-stack">
            <div v-for="t in targets" :key="t.id" class="ra-target cr-stack">
              <div>
                <span class="cr-text-strong">{{ t.name }}</span>
                <CrBadge class="ra-ml">{{ t.kind === 'local' ? 'server disk' : 'S3' }}</CrBadge>
              </div>
              <div class="cr-text-muted ra-wrap-line">{{ t.where }}</div>
              <div v-if="t.lastError" class="cr-text-muted ra-wrap-line">
                Last test failed: {{ t.lastError }}
              </div>
              <div v-else-if="t.lastTestedAt" class="cr-text-muted">
                Tested {{ when(t.lastTestedAt) }}
              </div>
              <span class="cr-inline">
                <template v-if="can('backup.target.test') && servers.length">
                  <select
                    v-if="servers.length > 1"
                    :value="testFrom[t.id] ?? ''"
                    class="cr-select ra-select-sm"
                    :aria-label="`Test ${t.name} from server`"
                    @change="testFrom[t.id] = ($event.target as HTMLSelectElement).value"
                  >
                    <option value="">From {{ servers[0].name }}</option>
                    <option v-for="s in servers.slice(1)" :key="s.id" :value="s.id">
                      From {{ s.name }}
                    </option>
                  </select>
                  <CrButton
                    size="sm"
                    @click="
                      op('backup.target.test', {
                        targetId: t.id,
                        serverId: testFrom[t.id] || servers[0].id,
                      })
                    "
                    >Test</CrButton
                  >
                </template>
                <CrButton v-if="isAdmin" size="sm" variant="plain" @click="revealKey(t.id)"
                  >Show key</CrButton
                >
                <CrButton
                  v-if="can('backup.target.remove')"
                  size="sm"
                  variant="plain"
                  @click="op('backup.target.remove', { targetId: t.id })"
                  >Remove</CrButton
                >
              </span>
            </div>
            <p v-if="!targets.length" class="cr-text-muted" style="margin: 0">
              Add a target first: an S3 bucket (best kept off this server) or the server's disk.
            </p>
            <form v-if="can('backup.target.set')" class="cr-stack" @submit.prevent="addTarget">
              <input
                v-model="target.name"
                class="cr-input"
                placeholder="Name, e.g. Offsite R2"
                aria-label="Target name"
                required
              />
              <select v-model="target.kind" class="cr-select" aria-label="Target type">
                <option value="s3">S3-compatible storage</option>
                <option value="local">Server disk (not offsite)</option>
              </select>
              <template v-if="target.kind === 's3'">
                <input
                  v-model="target.endpoint"
                  class="cr-input cr-mono"
                  placeholder="https://s3.example.com"
                  aria-label="S3 endpoint"
                  required
                />
                <div class="cr-inline">
                  <input
                    v-model="target.bucket"
                    class="cr-input"
                    placeholder="Bucket"
                    aria-label="Bucket"
                    required
                  />
                  <input
                    v-model="target.region"
                    class="cr-input"
                    placeholder="Region (auto)"
                    aria-label="Region"
                  />
                </div>
                <input
                  v-model="target.prefix"
                  class="cr-input cr-mono"
                  placeholder="Folder (optional), e.g. rootadmin/"
                  aria-label="Folder"
                />
                <input
                  v-model="target.accessKey"
                  class="cr-input cr-mono"
                  placeholder="Access key ID"
                  aria-label="Access key ID"
                  autocomplete="off"
                  required
                />
                <input
                  v-model="target.secretKey"
                  class="cr-input cr-mono"
                  type="password"
                  placeholder="Secret access key (stored encrypted)"
                  aria-label="Secret access key"
                  autocomplete="off"
                  required
                />
              </template>
              <div><CrButton type="submit">Add target</CrButton></div>
            </form>
          </div>
        </CrCard>

        <CrCard v-if="targets.length && subjects.length" title="Back up now">
          <form class="cr-card__section cr-stack" @submit.prevent="backUpNow">
            <select v-model="now.addonId" class="cr-select" aria-label="Database to back up">
              <option value="">{{ subjects[0].name }}</option>
              <option v-for="a in subjects.slice(1)" :key="a.id" :value="a.id">{{ a.name }}</option>
            </select>
            <p v-if="nowSubject === PANEL" class="cr-text-muted ra-wrap-line" style="margin: 0">
              {{ PANEL_NOTE }}
            </p>
            <select v-model="now.targetId" class="cr-select" aria-label="Backup target">
              <option value="">To {{ targets[0].name }}</option>
              <option v-for="t in targets.slice(1)" :key="t.id" :value="t.id">
                To {{ t.name }}
              </option>
            </select>
            <div><CrButton type="submit" variant="primary">Back up now</CrButton></div>
          </form>
        </CrCard>

        <CrCard v-if="targets.length && scheduleSubjects.length" title="Schedule backups">
          <form class="cr-card__section cr-stack" @submit.prevent="addSchedule">
            <select v-model="plan.addonId" class="cr-select" aria-label="Database to schedule">
              <option value="">{{ scheduleSubjects[0].name }}</option>
              <option v-for="a in scheduleSubjects.slice(1)" :key="a.id" :value="a.id">
                {{ a.name }}
              </option>
            </select>
            <p v-if="planSubject === PANEL" class="cr-text-muted ra-wrap-line" style="margin: 0">
              {{ PANEL_NOTE }}
            </p>
            <select v-model="plan.targetId" class="cr-select" aria-label="Schedule target">
              <option value="">To {{ targets[0].name }}</option>
              <option v-for="t in targets.slice(1)" :key="t.id" :value="t.id">
                To {{ t.name }}
              </option>
            </select>
            <select v-model="plan.schedule" class="cr-select" aria-label="How often">
              <option v-for="s in SCHEDULES" :key="s.value" :value="s.value">{{ s.label }}</option>
              <option value="custom">Custom cron…</option>
            </select>
            <input
              v-if="plan.schedule === 'custom'"
              v-model="plan.custom"
              class="cr-input cr-mono"
              placeholder="30 2 * * *"
              aria-label="Cron schedule"
              required
            />
            <label class="cr-inline">
              <span class="cr-text-secondary">Keep the newest</span>
              <input
                v-model="plan.keep"
                class="cr-input ra-num-input"
                type="number"
                min="1"
                max="1000"
                aria-label="Backups to keep"
              />
            </label>
            <div><CrButton type="submit">Save schedule</CrButton></div>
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
